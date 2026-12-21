import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth";
import { type Caller, callerFrom } from "./auth/caller";
import { protectMcp } from "./auth/protect-mcp";
import { contextOf, listStaff } from "./auth/offices";
import { refuseHttp } from "./https";
import { NotesStore } from "./notes/store";
import { findPage, servePage } from "./pages";
import { registerSummarizeNotesPrompt } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

/**
 * Tells clients with an open `subscriptions/listen` stream that the list of
 * note resources changed, so they can call resources/list again. It goes
 * through the handler's `notify` controls, which reach only the streams this
 * copy of the Worker holds open (see NOTES.md). The message says only that a
 * list changed, never whose or what: each client then lists its own notes.
 */
function notesChanged(): void {
  handler.notify.resourcesChanged();
}

/**
 * The factory: called once for EVERY request. It builds a brand-new McpServer
 * and registers all three primitives on it, so no request can ever see another
 * request's server, arguments or results. The notes themselves live in Workers
 * KV (the NOTES binding), never in this Worker's memory.
 *
 * `caller` is fixed here, before any tool runs, so a tool can use it but
 * nothing in a tool call can change it.
 */
function createServer(caller: Caller): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
  // The factory isn't handed `env`, so read the bindings from `cloudflare:workers`.
  const store = new NotesStore(env.NOTES, caller);

  // Tools: the model decides when to call them.
  registerListNotes(server, store, caller);
  registerGetNote(server, store, caller);
  registerCreateNote(server, store, caller, notesChanged);
  registerDeleteNote(server, store, caller, notesChanged);
  registerListCompanyMembers(server, caller, async (limit, offset) =>
    listStaff(await contextOf(getAuth()), caller.orgId, limit, offset),
  );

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
const handler = createMcpHandler(({ authInfo }) => createServer(callerFrom(authInfo)), {
  route: "/mcp",
  // Claude and ChatGPT call from their own servers, not from a web page, so no
  // other website gets permission to call this from a browser.
  corsOptions: false,
});

/**
 * The only Better Auth addresses open to the internet: what an AI app needs to
 * discover this server, register and get tokens. Better Auth has many more,
 * including one that lists an office's staff to any member. Our pages call
 * those on the server, so they stay closed here.
 */
const PUBLIC_AUTH_PATHS: ReadonlySet<string> = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server/api/auth",
  "/api/auth/.well-known/oauth-authorization-server",
  "/api/auth/jwks",
  "/api/auth/error",
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/revoke",
  "/api/auth/oauth2/introspect",
]);

export default {
  // Cloudflare needs an object with fetch(), not the handler as the default export.
  async fetch(request) {
    const refused = refuseHttp(request, env.BETTER_AUTH_URL);
    if (refused) return refused;

    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return protectMcp(getAuth(), request, handler);
    if (PUBLIC_AUTH_PATHS.has(pathname)) return getAuth().handler(request);
    const page = findPage(pathname);
    if (page) return servePage(page, getAuth(), request);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
