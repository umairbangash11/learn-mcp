import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth/instance";
import { authPage } from "./auth/pages";
import { NotesStore } from "./notes/store";
import { registerSummarizeNotesPrompt } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

/**
 * Tells clients with an open `subscriptions/listen` stream that the list of
 * note resources changed, so they can call resources/list again. It goes
 * through the handler's `notify` controls, which reach only the streams this
 * copy of the Worker holds open (see NOTES.md).
 */
function notesChanged(): void {
  handler.notify.resourcesChanged();
}

/**
 * The factory: called once for EVERY request. It builds a brand-new McpServer
 * and registers all three primitives on it, so no request can ever see another
 * request's server, arguments or results. The notes themselves live in Workers
 * KV (the NOTES binding), never in this Worker's memory.
 */
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
  // The factory isn't handed `env`, so read the bindings from `cloudflare:workers`.
  const store = new NotesStore(env.NOTES);

  // Tools: the model decides when to call them.
  registerListNotes(server, store);
  registerGetNote(server, store);
  registerCreateNote(server, store, notesChanged);
  registerDeleteNote(server, store, notesChanged);

  // Resources: the app or the user decides what to attach.
  registerNoteResources(server, store);

  // Prompts: the user picks one to start a task.
  registerSummarizeNotesPrompt(server);

  return server;
}

/**
 * The handler: created ONCE, when the Worker starts. It holds only
 * configuration (the route and the factory) and its notification bus, never
 * request data, so it is safe to share across requests. Cloudflare recommends
 * module scope for it.
 */
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  // Wrangler needs an object with fetch(), not the handler as the default export.
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: its API (sign-in, OAuth authorize/token/register, JWKS) and
    // the discovery documents clients read after a 401:
    //   /.well-known/oauth-protected-resource      which auth server protects /mcp
    //   /.well-known/oauth-authorization-server    that server's endpoints and features
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // The sign-in, choose-company and consent pages.
    const page = authPage(request);
    if (page) return page;

    // Everything else goes to the MCP handler, which serves /mcp.
    // (Step 4's next prompt puts /mcp behind a token check.)
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
