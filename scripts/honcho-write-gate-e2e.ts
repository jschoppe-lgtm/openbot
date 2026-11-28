import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentApproval, ConversationSnapshot, McpServerConfig } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { AttentionRegistry } from "../src/backend/agent/attention-registry";
import { approveHonchoWrite, type HonchoApprovalContext } from "../src/backend/agent/honcho-write-approval";
import { McpGateway } from "../src/backend/agent/mcp-gateway";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { toMcpOperationError } from "../src/backend/mcp-effects";
import {
  claudeMcpServers,
  codexMcpServers,
  NO_MCP_TOOL_RUNTIMES,
  usableMcpServers,
} from "../src/backend/mcp-provider-shapes";
import { McpServerStore } from "../src/backend/mcp-server-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";

const OUTPUT = resolve(import.meta.dirname, "../.openbot-build/honcho-write-gate-e2e");
const ENDPOINT = "https://nuc12.tail740499.ts.net:8443/mcp";
const folder = await mkdtemp(join(tmpdir(), "honcho-gate-e2e-"));
const database = new OpenBotDatabase(folder);
const checks: string[] = [];
const agents = ["Sharp", "Codex", "Claude"].map((name) => ({ id: name.toLowerCase(), name }));
const snapshots = new Map(
  agents.map((agent): [string, ConversationSnapshot] => [
    agent.id,
    {
      agentId: agent.id,
      threadId: `thread-${agent.id}`,
      activeTurnId: `turn-${agent.id}`,
      revision: 0,
      messages: [],
    },
  ]),
);
const client = new CodexAppServerClient("/nonexistent/honcho-test-provider");
let contextAvailable = true;
const context = (id: string): HonchoApprovalContext | null => {
  const snapshot = snapshots.get(id);
  return contextAvailable && snapshot ? { snapshot, client } : null;
};
let nextCard = Promise.withResolvers<AgentApproval>();
let cardCount = 0;
const resolutions = new Map<string | number, ReturnType<typeof Promise.withResolvers<void>>>();
const registry = new AttentionRegistry({
  conversation: {
    agentForThread: (thread) => agents.find((agent) => `thread-${agent.id}` === thread)?.id,
    publicThreadId: (_agent, thread) => thread,
    ensureSnapshot: (id) => {
      const snapshot = snapshots.get(id);
      assert.ok(snapshot);
      return snapshot;
    },
    emitConversation: () => {},
  },
  browser: { listTabs: () => [], toolCanUseTab: () => false, beginTakeover: () => Effect.void, endTakeover: () => {} },
  hostedSites: { prepareApproval: () => Effect.succeed(null), resolveApproval: () => Effect.void },
  routines: { markNeedsAttention: () => {}, markRunningForTurn: () => {}, runsTurn: () => false },
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
  emit: (event) => {
    if (event.type === "approval") {
      cardCount++;
      resolutions.set(event.approval.requestId, Promise.withResolvers<void>());
      nextCard.resolve(event.approval);
    }
    if (event.type === "agent-input-resolved") resolutions.get(event.requestId)?.resolve();
  },
  emitError: () => {},
  emitRuntimeSnapshot: () => {},
});
let writes = 0;
let upstreamMode: "normal" | "redirect" | "drop" = "normal";
let attempts = 0;
const upstream = createServer((request, response) => {
  void (async () => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(parts).toString("utf8"));
    assert.ok(isDynamicRecord(message));
    if (message.method === "tools/call") {
      attempts++;
      if (upstreamMode === "drop") {
        request.socket.destroy();
        return;
      }
      if (upstreamMode === "redirect") {
        response.writeHead(307, { location: "/elsewhere" }).end();
        return;
      }
    }
    const params = isDynamicRecord(message.params) ? message.params : {};
    if (params.name === "ops_write") writes++;
    const result =
      message.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "synthetic-honcho", version: "1" },
          }
        : message.method === "tools/list"
          ? { tools: ["ops_read", "ops_write"].map((name) => ({ name, inputSchema: { type: "object" } })) }
          : { content: [{ type: "text", text: "synthetic result" }] };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  })().catch(() => {
    response.writeHead(500).end();
  });
});
await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
const address = upstream.address();
assert.ok(address && typeof address !== "string");
const local = `http://127.0.0.1:${address.port}/mcp`;
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === new URL(ENDPOINT).origin && url.pathname === "/mcp") return originalFetch(local, init);
  assert.equal(url.hostname, "127.0.0.1", "the test must not use an external service");
  return originalFetch(input, init);
}, originalFetch);
let gateway: McpGateway | undefined;
const denied = new Set<string>();
function row(name: string): McpServerConfig {
  return {
    id: "",
    name,
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: ENDPOINT,
    headers: [{ key: "Authorization", value: "Bearer synthetic-test-only" }],
  };
}
const writeCall = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "ops_write", arguments: { text: "synthetic note" } },
};
const check = (name: string) => checks.push(name);

try {
  await runCauseEffect(database.initialize());
  const store = new McpServerStore(
    database,
    createOpenBotLogger("honcho-test-store", () => undefined),
  );
  const opened = new McpGateway({
    servers: store,
    credentials: NO_PROVIDER_CREDENTIALS,
    computerUseMcpServer: () => null,
    agents: () => agents,
    honcho: {
      allows: (server, agent) =>
        !denied.has(agent) &&
        store.list().some((config) => config.id === server && config.name === `honcho-ops-${agent}`),
      approve: (request) =>
        approveHonchoWrite({ attention: registry, context, redact: (text) => opened.redactForAgent(text) }, request),
    },
    logger: createOpenBotLogger("honcho-test-gateway", () => undefined),
    hooks: { emitError: () => {}, refreshAllAgentRuntimes: () => Effect.void },
  });
  gateway = opened;
  for (const name of ["honcho-ops", ...agents.map((agent) => `honcho-ops-${agent.id}`)])
    await runCauseEffect(opened.save({ config: row(name) }));
  const saved = (name: string) => {
    const config = store.list().find((candidate) => candidate.name === name);
    assert.ok(config);
    return config;
  };
  const post = async (
    agentId: string,
    body: unknown = writeCall,
    config = saved(`honcho-ops-${agentId}`),
    signal?: AbortSignal,
  ) => {
    const endpoint = await runCauseEffect(opened.endpoint(config, agentId));
    assert.ok(!("error" in endpoint));
    const reply = await fetch(endpoint.url, {
      method: "POST",
      ...(signal ? { signal } : {}),
      headers: {
        authorization: `Bearer ${endpoint.authorization}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return reply.status === 202 ? null : await reply.json();
  };
  const decide = async (decision: "accept" | "decline") => {
    const card = await nextCard.promise;
    nextCard = Promise.withResolvers<AgentApproval>();
    await runCauseEffect(registry.respondToApproval({ requestId: card.requestId, decision }, { owner: true }));
    return card;
  };
  const assertRefused = async (result: Promise<unknown>) => {
    const before = writes;
    const reply = await result;
    assert.ok(reply === null || (isDynamicRecord(reply) && "error" in reply) || Array.isArray(reply));
    assert.equal(writes, before);
  };

  for (const agent of agents) {
    const config = saved(`honcho-ops-${agent.id}`);
    const usable = await runCauseEffect(
      usableMcpServers(
        [config],
        NO_MCP_TOOL_RUNTIMES,
        (server, id) => opened.endpoint(server, id).pipe(toMcpOperationError),
        agent.id,
      ),
    );
    const shapes = JSON.stringify([claudeMcpServers(usable), codexMcpServers(usable)]);
    assert.ok(!shapes.includes("synthetic-test-only"), "provider handoff does not expose the upstream credential");
    assert.ok(shapes.includes("127.0.0.1"));
    await post(agent.id, { ...writeCall, params: { name: "ops_read", arguments: {} } });
    const before = writes;
    const pending = post(agent.id);
    const card = await nextCard.promise;
    assert.equal(card.agentId, agent.id);
    assert.equal(writes, before, "write is held before approval");
    registry.answerGrantedRequests();
    assert.equal(writes, before, "full access cannot auto-approve the gate");
    await assert.rejects(
      runCauseEffect(registry.respondToApproval({ requestId: card.requestId, decision: "accept" }, { owner: false })),
    );
    await decide("accept");
    await pending;
    assert.equal(writes, before + 1);
    const rejected = post(agent.id);
    await decide("decline");
    await assertRefused(rejected);
    check(`${agent.name}: proxy handoff, read, owner-only approval, one write and rejection`);
  }
  assert.equal(cardCount, 6, "reads do not ask; every write asks again");
  await assertRefused(post("claude", writeCall, saved("honcho-ops-sharp")));
  await assertRefused(post("sharp", [writeCall]));
  await assertRefused(post("sharp", { ...writeCall, params: { name: "other_write", arguments: {} } }));
  await assertRefused(post("sharp", { ...writeCall, id: undefined }));
  const privateEndpoint = await runCauseEffect(opened.endpoint(saved("honcho-ops-sharp"), "sharp"));
  assert.ok(!("error" in privateEndpoint));
  for (const authorization of ["", "Bearer wrong-synthetic-credential"]) {
    const reply: Response = await fetch(privateEndpoint.url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
      },
      body: JSON.stringify(writeCall),
    });
    assert.equal(reply.status, 403);
  }
  check("wrong agent, batch, unknown tools, notifications and unauthenticated calls fail closed");
  const redacted = post("sharp", {
    ...writeCall,
    params: { name: "ops_write", arguments: { note: "Bearer synthetic-test-only" } },
  });
  const secretCard = await nextCard.promise;
  assert.ok(!secretCard.command?.includes("synthetic-test-only"), "approval preview redacts saved credentials");
  await decide("decline");
  await assertRefused(redacted);
  check("saved credentials are absent from the approval preview");

  const changed = post("sharp");
  await nextCard.promise;
  denied.add("sharp");
  await decide("accept");
  await assertRefused(changed);
  denied.clear();
  const moved = post("sharp");
  await nextCard.promise;
  const original = saved("honcho-ops-sharp");
  store.save({ ...original, headers: [{ key: "Authorization", value: "replacement-synthetic-only" }] });
  await decide("accept");
  await assertRefused(moved);
  store.save(original);
  check("assignment and credential changes invalidate pending approval");

  contextAvailable = false;
  await assertRefused(post("sharp"));
  contextAvailable = true;
  const stopped = post("sharp");
  await nextCard.promise;
  const sharp = snapshots.get("sharp");
  assert.ok(sharp);
  sharp.activeTurnId = "next-turn";
  await decide("accept");
  await assertRefused(stopped);
  check("missing context and changed turn cannot write");

  const controller = new AbortController();
  const cancelled = post("sharp", writeCall, original, controller.signal).catch(() => null);
  const cancelledCard = await nextCard.promise;
  nextCard = Promise.withResolvers<AgentApproval>();
  controller.abort();
  await cancelled;
  await resolutions.get(cancelledCard.requestId)?.promise;
  await assert.rejects(
    runCauseEffect(
      registry.respondToApproval({ requestId: cancelledCard.requestId, decision: "accept" }, { owner: true }),
    ),
  );
  check("cancelled approval cannot be accepted later");

  const direct = runCauseEffect(
    opened.callTool(saved("honcho-ops-codex"), "ops_write", { text: "direct synthetic" }, "codex"),
  );
  await decide("accept");
  assert.ok("result" in (await direct));
  assert.ok("error" in (await runCauseEffect(opened.callTool(original, "ops_write", {}))));
  check("fallback tool calls use the same gate; missing caller fails closed");

  for (const mode of ["redirect", "drop"] as const) {
    upstreamMode = mode;
    const before = attempts;
    const failed = post("sharp");
    await decide("accept");
    await failed;
    assert.equal(attempts, before + 1, "an approved write is not retried or redirected");
    check(`no write replay after ${mode}`);
  }
  upstreamMode = "normal";
  const shared = saved("honcho-ops");
  const sharedBefore = JSON.stringify(shared);
  const endpoint = await runCauseEffect(opened.endpoint(shared, "sharp"));
  assert.ok(!("error" in endpoint) && !endpoint.proxied);
  assert.equal(JSON.stringify(saved("honcho-ops")), sharedBefore);
  check("shared connector configuration and direct handoff are unchanged");

  await runCauseEffect(
    Effect.gen(function* () {
      const fiber = yield* approveHonchoWrite(
        { attention: registry, context, redact: (text) => text },
        {
          agentId: "sharp",
          serverName: "honcho-ops-sharp",
          argumentsJson: "{}",
          signal: new AbortController().signal,
        },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust(120_001);
      assert.equal(yield* Fiber.join(fiber), false);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  const expired = await nextCard.promise;
  await assert.rejects(
    runCauseEffect(registry.respondToApproval({ requestId: expired.requestId, decision: "accept" }, { owner: true })),
  );
  check("two-minute timeout removes approval and refuses a late answer");
  await mkdir(OUTPUT, { recursive: true });
  await writeFile(join(OUTPUT, "report.json"), `${JSON.stringify({ passed: true, checks, writes }, null, 2)}\n`);
  process.stdout.write(`PASS ${checks.length} checks. Report: ${join(OUTPUT, "report.json")}\n`);
} finally {
  if (gateway) await runCauseEffect(gateway.close());
  globalThis.fetch = originalFetch;
  upstream.closeAllConnections();
  await new Promise<void>((done) => upstream.close(() => done()));
  database.close();
  await rm(folder, { recursive: true, force: true });
}
