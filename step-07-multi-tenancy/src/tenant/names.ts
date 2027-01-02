import type { TenantContext } from "./context";

/**
 * Names for everything stored outside Postgres, where no row-level security helps.
 * Each name starts with the company, so two companies can never share an entry.
 * Always use these helpers: a name put together by hand is easy to get wrong.
 */

/** Refuses an empty part, or one with a colon: ("a:b") and ("a", "b") would give the same name. */
function checked(part: string): string {
  if (part === "" || part.includes(":")) throw new Error("A part of a tenant name can't be empty or contain a colon.");
  return part;
}

/** A Workers KV key: tenantKey(ctx, "settings") is org:<orgId>:settings. */
export function tenantKey({ orgId }: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  return ["org", orgId, ...parts].map(checked).join(":");
}

/** The name of a user's own Durable Object: org:<orgId>:user:<userId>. */
export function tenantObjectName({ orgId, userId }: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey({ orgId }, "user", userId);
}
