import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

/**
 * The factory: called once for EVERY request. It builds a brand-new McpServer
 * and registers the tools on it, so no request can ever see another request's
 * server, arguments or results. Nothing here is stored outside the function.
 */
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });
  registerGreet(server);
  registerGetTime(server);
  return server;
}

/**
 * The handler: created ONCE, when the Worker starts. It holds only
 * configuration (the route and the factory), never request data, so it is
 * safe to share across requests. Cloudflare recommends module scope for it.
 */
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  // Wrangler needs an object with fetch(), not the handler as the default export.
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
