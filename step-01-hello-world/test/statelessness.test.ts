import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries its own
// protocol version and client capabilities in `_meta`, and the method (and,
// for tools/call, the tool name) is mirrored in headers.
const PROTOCOL_VERSION = "2026-07-28";

async function callGreet(id: number, name: string): Promise<unknown> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
      // A real client always sends Host. The handler checks it (DNS-rebinding
      // protection), and a test request made in-process has none unless we add it.
      Host: "localhost",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
        name: "greet",
        arguments: { name },
      },
    }),
  });

  expect(response.status).toBe(200);
  return parseJsonRpc(response);
}

/** Reads a JSON-RPC message from either a JSON body or a one-event SSE stream. */
async function parseJsonRpc(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text);
  }
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) throw new Error(`No data line in SSE response: ${text}`);
  return JSON.parse(dataLine.slice("data: ".length));
}

describe("a stateless server", () => {
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Fire all 20 at once so they overlap inside the same Worker isolate.
    const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    replies.forEach((reply, i) => {
      const expected = `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`;
      expect(reply).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: {
          content: [{ type: "text", text: expected }],
          structuredContent: { greeting: expected },
        },
      });
    });
  });
});
