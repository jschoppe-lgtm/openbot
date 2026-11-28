# Honcho wave 1 approval gate: review candidate

Status: local source candidate. Deployment is held. No production configuration or token file is changed by this work.

Base: OpenBot v0.81.1, commit `0d2cf1e6657d77f4abcae20c70c7602d7310b66c`. The NUC installed package reported 0.81.1 during preparation on 2026-11-28.

## Scope and behavior

| Connector | Agent | Endpoint |
| --- | --- | --- |
| honcho-ops-sharp | Sharp | https://nuc12.tail740499.ts.net:8443/mcp |
| honcho-ops-codex | Codex | https://nuc12.tail740499.ts.net:8443/mcp |
| honcho-ops-claude | Claude | https://nuc12.tail740499.ts.net:8443/mcp |

The host sends these HTTP connectors through its authenticated loopback MCP proxy. The provider receives a connector-and-agent-specific proxy credential, not the upstream Honcho credential. OpenBot account fragments on the saved URL are supported. Other URLs fail closed for these connector names.

`ops_read`, initialization and tool listing can pass without a write approval. Each `ops_write` call requires a separate owner approval through the existing OpenBot approval card. The card identifies the connector and tool, and shows the arguments after normal secret redaction. There is no new Marketplace dropdown. The enforcement is in the host.

Full access and automatic approval cannot accept this card. A non-owner cannot accept it through the remote approval route. There is no lasting allow choice. The request expires after two minutes, or sooner if its MCP client disconnects. Decline, cancellation, missing context, a changed turn, a changed credential or assignment, and a disabled or removed connector prevent forwarding. The gateway fallback call path uses the same gate.

Only one active, ordinary OpenBot chat is supported per agent while asking. Task execution threads, channel execution threads, external messaging lanes, absent context, and ambiguous concurrent turns are refused. A fresh request in the agent's OpenBot chat is required. This bounded restriction avoids showing an approval in the wrong chat. A future need for concurrent task or routine writes requires session-specific route binding.

Only the two named tools are allowed through a dedicated route. Batches, unrecognized methods and tools, tool calls without a request ID, and write arguments over 8 KiB are refused. Approved requests are not automatically retried, refreshed, or redirected. An upstream failure must lead to a fresh request and approval.

## Security boundary and limits

This protects calls through the three dedicated connectors. It does not sandbox an agent with full filesystem and shell access. An agent that can obtain an upstream credential and send its own HTTP request is outside this boundary. No token is revoked or rotated, and the protected shared tokens are untouched.

The shared connector retains its existing behavior. It remains a possible alternate path until the original wave 1 step removes it from Sharp, Codex and Claude after all three dedicated connections work. Keep it assigned to every other agent. The patch does not make this assignment change itself.

The proxy already exists on loopback and requires an HMAC-derived bearer credential bound to a route and agent. The new path preserves that authentication. It forwards only the saved upstream headers, never the proxy bearer. Approval input contains arguments only, not connector credentials. Configuration and access are checked again after approval. Existing OAuth routes keep their refresh and redirect behavior.

No database migration, wire contract, general agent permission, display or power change is included. Existing owner approval cards and response routes serve local and joined clients. The service tests cover the registry's owner check; a rendered desktop/mobile approval flow on the patched Linux host is still a release gate.

## Validation

Run serially from this checkout:

```sh
bun scripts/honcho-write-gate-e2e.ts
bun scripts/mcp-oauth-e2e.ts
bun run typecheck:node
```

The gate test uses a fresh temporary database, the real gateway, loopback HTTP proxy and approval registry, with a synthetic upstream server and controlled provider-facing requests. It uses no real token and never contacts Honcho. Its report is `.openbot-build/honcho-write-gate-e2e/report.json`. The OAuth regression report is `.openbot-build/mcp-oauth-e2e/report.json`. The new gate test is included in CI and its artifact upload.

The test verifies both Claude and Codex provider handoff shapes and the gateway fallback. It does not start real provider CLIs, deploy the Linux host, or prove a real agent write/read-back. Repository-wide checks, packaging, Linux service tests and rendered UI checks remain for CI and an authorized release.

## Release hold and remaining wave 1 steps

Do not apply this candidate or restart the NUC as part of preparation. Review and a separate deployment authorization are required. Before an authorized release, verify the exact serving version and artifact, idle provider turns, required build/release checks, and a rollback artifact from that same version. Do not downgrade the database.

After installation, verify that new provider turns use the loopback handoff. Existing provider sessions must refresh through OpenBot's runtime fingerprint mechanism; a still-running session with an old direct connector is not protected by this patch. Use the actual patched host and an explicitly approved synthetic write to verify that pending, decline and cancellation cause no write, and accept causes one write and a read-back. Test each of the three agents.

Then complete the original connector setup and exact assignments. Only after all three work, remove the shared connector assignment for those three. Clear the Mac clipboard after each credential paste. Remove the temporary `~/.wave1` files and have John run the original sudo cleanup command. Preserve `openbot-nuc`, `mausbot-1` and `/etc/openbot-secrets/honcho-ops.token` throughout. No cleanup or sudo command is run by this candidate.
