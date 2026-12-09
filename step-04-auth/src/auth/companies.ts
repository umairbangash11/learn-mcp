/**
 * Company (tenant) lookups in the auth database. Better Auth's organization
 * plugin calls a company an "organization"; its tables are `organization` and
 * `member` (one row per person per company, with their role).
 *
 * These are plain reads on D1 so the auth hooks can check membership without
 * going through an HTTP endpoint. They never trust a company ID on its own:
 * every lookup is for a user ID AND a company ID together.
 */

/** The only roles this server knows. Admins can do more than members. */
export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export interface Membership {
  orgId: string;
  role: Role;
}

function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** Every company the user belongs to, oldest membership first (so the personal company comes first). */
export async function listMemberships(db: D1Database, userId: string): Promise<Membership[]> {
  const { results } = await db
    .prepare('SELECT "organizationId" AS orgId, "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC')
    .bind(userId)
    .all<{ orgId: string; role: string }>();
  // A role we don't recognise is treated as no membership, never as a guess.
  return results.filter((row) => isRole(row.role)) as Membership[];
}

/** The user's role in one company, or null when they aren't (or are no longer) a member. */
export async function findMembership(db: D1Database, userId: string, orgId: string): Promise<Membership | null> {
  const row = await db
    .prepare('SELECT "organizationId" AS orgId, "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
    .bind(userId, orgId)
    .first<{ orgId: string; role: string }>();
  return row && isRole(row.role) ? { orgId: row.orgId, role: row.role } : null;
}
