import type { McpServerConfig } from "@openbot/contracts/ipc";
import { withoutMcpAccountFragment } from "@openbot/contracts/mcp-accounts";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { McpOperationError } from "../mcp-effects";
import { mcpOAuthProxyAgentKey, mcpOAuthProxyRoute } from "../mcp-oauth-proxy";
import { mcpFingerprintValues } from "../mcp-provider-shapes";

const AGENTS = new Map([
  ["honcho-ops-sharp", "Sharp"],
  ["honcho-ops-codex", "Codex"],
  ["honcho-ops-claude", "Claude"],
]);
const ENDPOINT = "https://nuc12.tail740499.ts.net:8443/mcp";

export function isHonchoWaveOne(config: Pick<McpServerConfig, "name">): boolean {
  return AGENTS.has(config.name);
}

export interface HonchoWriteRequest {
  agentId: string;
  serverName: string;
  argumentsJson: string;
  signal: AbortSignal;
}

export interface HonchoWriteGateOptions {
  servers: () => readonly McpServerConfig[];
  agents: () => ReadonlyArray<{ id: string; name: string }>;
  allows: (serverId: string, agentId: string) => boolean;
  approve: (request: HonchoWriteRequest) => Effect.Effect<boolean, McpOperationError>;
}

export class HonchoWriteGate {
  constructor(readonly options: HonchoWriteGateOptions) {}

  target(route: string): McpServerConfig | undefined {
    return this.options
      .servers()
      .find(
        (config) =>
          isHonchoWaveOne(config) &&
          config.enabled &&
          config.transport === "http" &&
          withoutMcpAccountFragment(config.url) === ENDPOINT &&
          mcpOAuthProxyRoute(config.id, config.url) === route,
      );
  }

  readonly authorize = Effect.fn("HonchoWriteGate.authorize")(function* (
    this: HonchoWriteGate,
    route: string,
    agentKey: string | null,
    method: string,
    body: Buffer | null,
    signal: AbortSignal,
  ): Effect.fn.Return<boolean, McpOperationError> {
    const config = this.target(route);
    const agent = this.options.agents().find((candidate) => mcpOAuthProxyAgentKey(candidate.id) === agentKey);
    if (!config || !agent || agent.name !== AGENTS.get(config.name) || !this.options.allows(config.id, agent.id))
      return false;
    if (signal.aborted) return false;
    if (method === "GET" || method === "DELETE") return true;
    if (method !== "POST" || !body) return false;
    let message: unknown;
    try {
      message = JSON.parse(body.toString("utf8"));
    } catch {
      return false;
    }
    if (!isDynamicRecord(message) || message.jsonrpc !== "2.0") return false;
    if (
      ["initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list"].includes(
        String(message.method),
      )
    )
      return true;
    if (message.method !== "tools/call" || !isDynamicRecord(message.params)) return false;
    if (typeof message.id !== "string" && typeof message.id !== "number") return false;
    if (message.params.name === "ops_read") return true;
    if (message.params.name !== "ops_write" || !isDynamicRecord(message.params.arguments)) return false;
    const argumentsJson = JSON.stringify(message.params.arguments);
    if (Buffer.byteLength(argumentsJson) > 8192) return false;
    const fingerprint = mcpFingerprintValues([config])[0];
    const approved = yield* this.options.approve({ agentId: agent.id, serverName: config.name, argumentsJson, signal });
    const current = this.target(route);
    return (
      approved &&
      !signal.aborted &&
      current !== undefined &&
      mcpFingerprintValues([current])[0] === fingerprint &&
      this.options
        .agents()
        .some((candidate) => candidate.id === agent.id && candidate.name === AGENTS.get(current.name)) &&
      this.options.allows(current.id, agent.id)
    );
  }).bind(this);
}
