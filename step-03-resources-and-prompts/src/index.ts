import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { NotesStore } from "./notes/store";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

/**
 * The factory: called once for EVERY request. It builds a brand-new McpServer
 * and registers the tools on it, so no request can ever see another request's
 * server, arguments or results. The notes themselves live in Workers KV (the
 * NOTES binding), never in this Worker's memory.
 */
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  // The factory isn't handed `env`, so read the bindings from `cloudflare:workers`.
  const store = new NotesStore(env.NOTES);
  registerListNotes(server, store);
  registerGetNote(server, store);
  registerCreateNote(server, store);
  registerDeleteNote(server, store);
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
