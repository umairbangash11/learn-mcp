import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { connectAs } from "./oauth";

// The 2026-07-28 spec has no handshake: every request carries its own
// protocol version and client capabilities in `_meta`, and the method (and,
// for tools/call, prompts/get and resources/read, the name or URI) is
// mirrored in headers.
const PROTOCOL_VERSION = "2026-07-28";

const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
};

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string; uri?: string }[];
  structuredContent?: Record<string, unknown>;
}

export interface JsonRpcReply<R = unknown> {
  jsonrpc: "2.0";
  id: number;
  result?: R;
  error?: { code: number; message: string; data?: unknown };
}

let nextId = 1;

let defaultToken: Promise<string> | undefined;

/** A real access token for one test bookkeeper, fetched once per test file. */
function testToken(): Promise<string> {
  defaultToken ??= connectAs("Test Bookkeeper", "bookkeeper@example.com");
  return defaultToken;
}

/** Builds one MCP request. `token` null leaves the Authorization header out. */
export function mcpRequest(method: string, params: Record<string, unknown>, token: string | null): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    // A real client always sends Host. The handler checks it (DNS-rebinding
    // protection), and a test request made in-process has none unless we add it.
    Host: "localhost",
  };
  const name = params.name ?? params.uri;
  if (typeof name === "string") headers["Mcp-Name"] = name;
  if (token !== null) headers.Authorization = `Bearer ${token}`;

  return new Request("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: { _meta: META, ...params } }),
  });
}

/** Sends one request to the Worker in this process; returns the raw Response. */
export async function send(method: string, params: Record<string, unknown> = {}, token?: string | null): Promise<Response> {
  return exports.default.fetch(mcpRequest(method, params, token === undefined ? await testToken() : token));
}

/** Sends one request and returns its JSON-RPC reply. */
export async function rpc<R = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
): Promise<JsonRpcReply<R>> {
  const response = await send(method, params, token);
  expect(response.status).toBe(200);
  return readReply<R>(response);
}

/** Calls one tool, the way a real client would over HTTP. */
export function callTool(name: string, args: Record<string, unknown>, token?: string): Promise<JsonRpcReply<ToolResult>> {
  return rpc<ToolResult>("tools/call", { name, arguments: args }, token);
}

/** Calls a tool and returns its result, failing the test on a protocol error. */
export async function callToolOk(name: string, args: Record<string, unknown>, token?: string): Promise<ToolResult> {
  const reply = await callTool(name, args, token);
  expect(reply.error).toBeUndefined();
  if (!reply.result) throw new Error(`No result from ${name}`);
  return reply.result;
}

/** Reads a JSON-RPC message from either a JSON body or a one-event SSE stream. */
export async function readReply<R>(response: Response): Promise<JsonRpcReply<R>> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text);
  }
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  if (!dataLine) throw new Error(`No data line in SSE response: ${text}`);
  return JSON.parse(dataLine.slice("data: ".length));
}
