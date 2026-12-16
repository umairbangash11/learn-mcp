import { requireMcpAuth } from "@better-auth/mcp";
import type { StatelessMcpHandler } from "agents/mcp/server";
import { findCaller, toAuthInfo } from "./caller";
import { type Auth, MCP_SCOPE, mcpResource } from "./create-auth";

/**
 * Lets a request reach the MCP handler only with a valid token, and tells the
 * handler who is calling.
 *
 * `requireMcpAuth` checks the signature, issuer, expiry, audience (the token
 * was made for this server) and scope. Without a good token it answers 401,
 * with a WWW-Authenticate header saying where to find the sign-in server: that
 * answer is what makes Claude and ChatGPT start signing the user in.
 */
export async function protectMcp(auth: Auth, request: Request, handler: StatelessMcpHandler): Promise<Response> {
  // A browser's CORS preflight never carries a token. It gets headers only, no data.
  if (request.method === "OPTIONS") return handler.fetch(request);

  const { baseURL } = await auth.$context;
  const guarded = requireMcpAuth(
    auth,
    async (verified, claims) => {
      const caller = await findCaller(auth, claims);
      if (!caller) return notInOffice();
      return handler.fetch(verified, { authInfo: toAuthInfo(claims, caller) });
    },
    { resource: mcpResource(baseURL), requiredScopes: [MCP_SCOPE] },
  );
  return guarded(request);
}

/** 403, not 401: the token is genuine, but this person may no longer use this office. */
function notInOffice(): Response {
  const message = "You no longer belong to this office. Disconnect this server and connect again to choose another.";
  return Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status: 403 });
}
