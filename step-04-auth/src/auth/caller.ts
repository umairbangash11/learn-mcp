import type { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { type Auth, ORG_CLAIM } from "./create-auth";
import { contextOf, isRole, listMemberships, type Role } from "./offices";

/** What a verified token says: the second argument requireMcpAuth gives its handler. */
type Claims = Parameters<Parameters<typeof requireMcpAuth>[1]>[1];

/** Who is calling, and for which office. Tools get this; they never ask the model for it. */
export interface Caller {
  readonly userId: string;
  /** The office chosen when the app was connected. */
  readonly orgId: string;
  /** The role in that office right now, not when the token was made. */
  readonly role: Role;
}

/**
 * Turns the claims of an already verified token into a caller. The user and
 * office come from the token. The role comes from the membership table on every
 * request, so removing or demoting someone counts on their next call, while
 * their token is still valid. Returns null when they're no longer in the office.
 */
export async function findCaller(auth: Auth, claims: Claims): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string") return null;
  const memberships = await listMemberships(await contextOf(auth), userId);
  const role = memberships.find((m) => m.organizationId === orgId)?.role;
  return isRole(role) ? { userId, orgId, role } : null;
}

/** Packs the caller into the form the MCP SDK carries to the server factory. */
export function toAuthInfo(claims: Claims, caller: Caller): AuthInfo {
  return {
    // Left empty on purpose: no tool needs the token, so none can leak it or pass it on.
    token: "",
    clientId: String(claims.azp),
    scopes: String(claims.scope ?? "").split(" "),
    expiresAt: claims.exp,
    extra: { caller },
  };
}

/** Throws when there is no caller, so a route that skipped the token check can't serve anyone. */
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("The MCP server was reached without a verified caller.");
  return caller;
}
