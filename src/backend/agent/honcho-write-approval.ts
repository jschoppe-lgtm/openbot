import { randomUUID } from "node:crypto";
import type { ConversationSnapshot } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { AgentClient } from "../agent-client";
import type { AttentionRegistry } from "./attention-registry";
import type { HonchoWriteRequest } from "./honcho-write-gate";

export interface HonchoApprovalContext {
  client: AgentClient;
  snapshot: ConversationSnapshot;
}

export interface HonchoWriteApprovalOptions {
  attention: AttentionRegistry;
  context: (agentId: string) => HonchoApprovalContext | null;
  redact: (text: string) => string;
}

export const approveHonchoWrite = Effect.fn("approveHonchoWrite")(function* (
  options: HonchoWriteApprovalOptions,
  request: HonchoWriteRequest,
) {
  const context = options.context(request.agentId);
  const snapshot = context?.snapshot;
  if (!context || !snapshot?.activeTurnId || !snapshot.threadId || request.signal.aborted) return false;
  const { threadId, activeTurnId: turnId } = snapshot;
  const id = randomUUID();
  const abort = Effect.callback<boolean>((resume) => {
    const cancel = () => resume(Effect.succeed(false));
    if (request.signal.aborted) cancel();
    else request.signal.addEventListener("abort", cancel, { once: true });
    return Effect.sync(() => request.signal.removeEventListener("abort", cancel));
  });
  const decision = yield* options.attention
    .awaitToolApproval(
      context.client,
      {
        id,
        method: "openbot/tool-approval",
        params: { threadId, turnId },
        signal: request.signal,
      },
      {
        requestId: id,
        agentId: request.agentId,
        threadId,
        turnId,
        kind: "permissions",
        command: options.redact(request.argumentsJson),
        cwd: null,
        reason: sourceText("status.agent.mcpToolCall", { tool: "ops_write", name: request.serverName }),
        grantRoot: null,
        permissions: null,
      },
      { alwaysAsk: true, ownerOnly: true },
    )
    .pipe(
      Effect.map((answer) => answer === "accept"),
      Effect.raceFirst(abort),
      Effect.timeoutOrElse({ duration: 120_000, orElse: () => Effect.succeed(false) }),
      Effect.catch(() => Effect.succeed(false)),
      Effect.catchDefect(() => Effect.succeed(false)),
      Effect.ensuring(Effect.sync(() => options.attention.cancelRequest(context.client, id))),
    );
  const current = options.context(request.agentId);
  return (
    decision &&
    !request.signal.aborted &&
    current?.client === context.client &&
    current.snapshot.threadId === threadId &&
    current.snapshot.activeTurnId === turnId
  );
});
