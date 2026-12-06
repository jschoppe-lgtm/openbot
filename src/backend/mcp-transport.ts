import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export function exactMcpTransport(transport: StreamableHTTPServerTransport | StreamableHTTPClientTransport): Transport {
  const adapter: Transport = {
    start: () => transport.start(),
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
    ...("setProtocolVersion" in transport && typeof transport.setProtocolVersion === "function"
      ? { setProtocolVersion: (version: string) => transport.setProtocolVersion(version) }
      : {}),
  };
  Object.defineProperties(adapter, {
    onclose: {
      enumerable: true,
      get: () => transport.onclose,
      set: (value) => {
        transport.onclose = value;
      },
    },
    onerror: {
      enumerable: true,
      get: () => transport.onerror,
      set: (value) => {
        transport.onerror = value;
      },
    },
    onmessage: {
      enumerable: true,
      get: () => transport.onmessage,
      set: (value) => {
        transport.onmessage = value;
      },
    },
    sessionId: {
      enumerable: true,
      get: () => transport.sessionId,
    },
  });
  return adapter;
}
