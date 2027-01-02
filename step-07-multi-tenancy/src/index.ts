import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getAuth } from "./auth";
import { protectMcp } from "./auth/protect-mcp";
import { createInvitation, INVITATION_HOURS, listCompanies, removeFromOffice } from "./auth/members";
import { contextOf, listStaff } from "./auth/offices";
import { refuseHttp } from "./https";
import { findPage, servePage } from "./pages";
import { type TenantContext, tenantFrom } from "./tenant/context";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerGetCompanySettings, registerUpdateCompanySettings } from "./tools/company-settings";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListOrders } from "./tools/list-orders";
import { registerInviteMember, registerListMyCompanies, registerRemoveMember } from "./tools/members";

/**
 * The factory: called once for EVERY request. It builds a brand-new McpServer
 * and registers the tools on it, so no request can ever see another request's
 * server, arguments or results. The sales live in Neon and the accounts in D1,
 * never in this Worker's memory.
 *
 * `ctx` (the company, user, role and tier) is fixed before any tool runs, so a tool can use it but
 * nothing in a tool call can change it.
 */
function createServer(ctx: TenantContext): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-07", version: "1.0.0" });

  // Every tool works in the caller's own company only. Only list_my_companies names others: the user's own.
  registerDescribeSchema(server, ctx);
  registerCreateOrder(server, ctx);
  registerListOrders(server, ctx);
  registerGetSalesSummary(server, ctx);
  registerAnswerBusinessQuestion(server, ctx);
  registerCompareDesigns(server, ctx);
  registerGetCompanySettings(server, ctx);
  registerUpdateCompanySettings(server, ctx);

  // These four use the accounts in D1, always for the caller's own user and company.
  const { orgId, userId } = ctx;
  const accounts = () => contextOf(getAuth());
  registerListMyCompanies(server, ctx, async () => listCompanies(await accounts(), userId, orgId));
  registerListCompanyMembers(server, ctx, async (limit, offset) => listStaff(await accounts(), orgId, limit, offset));
  registerInviteMember(
    server,
    ctx,
    async (email, role) => createInvitation(await accounts(), { orgId, inviterId: userId, email, role }),
    { origin: new URL(env.BETTER_AUTH_URL).origin, hours: INVITATION_HOURS },
  );
  registerRemoveMember(server, ctx, async (email) => removeFromOffice(await accounts(), { orgId, callerId: userId, email }));

  return server;
}

/**
 * The handler: created ONCE, when the Worker starts. It holds only
 * configuration (the route and the factory), never request data, so it is safe
 * to share across requests. Cloudflare recommends module scope for it.
 */
const handler = createMcpHandler(({ authInfo }) => createServer(tenantFrom(authInfo)), {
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
