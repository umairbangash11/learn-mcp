import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries its own
// protocol version and client capabilities in `_meta`, and the method (and,
// for tools/call, the tool name) is mirrored in headers.
const PROTOCOL_VERSION = "2026-07-28";

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

export interface JsonRpcReply {
  jsonrpc: "2.0";
  id: number;
  result?: ToolResult;
  error?: { code: number; message: string };
}

let nextId = 1;

/** Calls one tool on the Worker in this process, the way a real client would over HTTP. */
export async function callTool(name: string, args: Record<string, unknown>): Promise<JsonRpcReply> {
  const id = nextId++;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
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
        name,
        arguments: args,
      },
    }),
  });

  expect(response.status).toBe(200);
  return (await parseJsonRpc(response)) as JsonRpcReply;
}

/** Calls a tool and returns its result, failing the test on a protocol error. */
export async function callToolOk(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const reply = await callTool(name, args);
  expect(reply.error).toBeUndefined();
  if (!reply.result) throw new Error(`No result from ${name}`);
  return reply.result;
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
