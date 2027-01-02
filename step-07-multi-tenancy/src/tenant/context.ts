import type { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { type Auth, ORG_CLAIM } from "../auth/create-auth";
import { contextOf, isRole, listMemberships, type Role } from "../auth/offices";

/** What a verified token says: the second argument requireMcpAuth gives its handler. */
type Claims = Parameters<Parameters<typeof requireMcpAuth>[1]>[1];

/** Where a company's business data lives: the shared tables, or a database of its own. */
export type Tier = "shared" | "enterprise";

/**
 * Who is calling, and for which company. It is made once per request, before any
 * tool runs, and every handler gets the same one. Nothing in it comes from a tool's
 * input, so the model can't choose whose data a call touches.
 */
export interface TenantContext {
  /** The company chosen when the app was connected. It decides which data a call may touch. */
  readonly orgId: string;
  readonly userId: string;
  /** The role in that company right now, not when the token was made. It decides what a call may do. */
  readonly role: Role;
  readonly tier: Tier;
  /** Made up by us for this one request, to find everything it did in the logs. */
  readonly requestId: string;
}

/**
 * Turns the claims of an already verified token into a tenant context. The user and
 * company come from the token. The role comes from the membership table on every
 * request, so removing or demoting someone counts on their next call, while
 * their token is still valid. Returns null when they're no longer in the company.
 */
export async function resolveTenant(auth: Auth, claims: Claims): Promise<TenantContext | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string") return null;
  const memberships = await listMemberships(await contextOf(auth), userId);
  const role = memberships.find((m) => m.organizationId === orgId)?.role;
  if (!isRole(role)) return null;
  // Every company is in the shared tables until the tenants table exists (instruction 4).
  return { orgId, userId, role, tier: "shared", requestId: crypto.randomUUID() };
}

/** Packs the context into the form the MCP SDK carries to the server factory. */
export function toAuthInfo(claims: Claims, ctx: TenantContext): AuthInfo {
  return {
    // Left empty on purpose: no tool needs the token, so none can leak it or pass it on.
    token: "",
    clientId: String(claims.azp),
    scopes: String(claims.scope ?? "").split(" "),
    expiresAt: claims.exp,
    extra: { tenant: ctx },
  };
}

/** Throws when there is no context, so a route that skipped the token check can't serve anyone. */
export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!ctx) throw new Error("The MCP server was reached without a verified tenant.");
  return ctx;
}
