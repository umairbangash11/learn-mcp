import type { AuthContext } from "better-auth";

/**
 * The tenant is an accounting office, stored as an "organization" in Better
 * Auth's tables. The roles keep Better Auth's names in the database; people see
 * the office's own words for them.
 */
export const ROLE_LABELS = { admin: "partner", member: "bookkeeper" } as const;
export type Role = keyof typeof ROLE_LABELS;

export function isRole(value: unknown): value is Role {
  return value === "admin" || value === "member";
}

export interface Membership {
  organizationId: string;
  role: string;
}

/**
 * Better Auth's database access, for the helpers below. The cast goes from the
 * type for exactly our options to the general one.
 */
export function contextOf(auth: { $context: Promise<unknown> }): Promise<AuthContext> {
  return auth.$context as Promise<AuthContext>;
}

/** Read from the database every time, so a removal or role change counts at once. */
export function listMemberships({ adapter }: AuthContext, userId: string): Promise<Membership[]> {
  return adapter.findMany<Membership>({ model: "member", where: [{ field: "userId", value: userId }] });
}

export async function isMember(ctx: AuthContext, userId: string, organizationId: string): Promise<boolean> {
  return (await listMemberships(ctx, userId)).some((m) => m.organizationId === organizationId);
}

/**
 * Gives a user with no office a personal one, as its partner. Returns its ID.
 * The slug is derived from the user ID and must be unique, so if an earlier try
 * stopped halfway, this one finishes it instead of making a second office.
 *
 * An office with members is finished. If the user isn't one of them, a partner removed
 * them, and signing in again must not let them back in: they get a new, empty office.
 */
export async function createPersonalOffice(
  ctx: AuthContext,
  userId: string,
  registerCompany: (orgId: string) => Promise<void>,
): Promise<string> {
  const { adapter, internalAdapter } = ctx;
  const user = await internalAdapter.findUserById(userId);
  const firstSlug = `personal-${userId.toLowerCase()}`;
  const createdAt = new Date();

  const earlier = await adapter.findOne<{ id: string }>({ model: "organization", where: [{ field: "slug", value: firstSlug }] });
  const removed =
    earlier !== null && (await adapter.count({ model: "member", where: [{ field: "organizationId", value: earlier.id }] })) > 0;
  const slug = removed ? `${firstSlug}-${crypto.randomUUID().slice(0, 8)}` : firstSlug;
  const office =
    (removed ? null : earlier) ??
    (await adapter.create<Record<string, unknown>, { id: string }>({
      model: "organization",
      data: { name: `${user?.name ?? "My"} (personal office)`, slug, createdAt },
    }));
  // Before the membership: without one, the next sign-in comes back here and finishes the job.
  await registerCompany(office.id);
  await adapter.create({
    model: "member",
    data: { organizationId: office.id, userId, role: "admin" satisfies Role, createdAt },
  });
  return office.id;
}

export interface StaffPage {
  members: { name: string; email: string; role: (typeof ROLE_LABELS)[Role] }[];
  nextOffset: number | null;
}

/** One page of an office's staff. Check that the caller is a partner before calling this. */
export async function listStaff(
  { adapter }: AuthContext,
  orgId: string,
  limit: number,
  offset: number,
): Promise<StaffPage> {
  const rows = await adapter.findMany<{ userId: string; role: string }>({
    model: "member",
    where: [{ field: "organizationId", value: orgId }],
    sortBy: { field: "createdAt", direction: "asc" },
    limit: limit + 1, // one extra row tells us whether there is another page
    offset,
  });
  const page = rows.slice(0, limit);
  if (page.length === 0) return { members: [], nextOffset: null };

  const users = await adapter.findMany<{ id: string; name: string; email: string }>({
    model: "user",
    where: [{ field: "id", operator: "in", value: page.map((m) => m.userId) }],
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const members = page.flatMap(({ userId, role }) => {
    const user = byId.get(userId);
    // Only what a partner needs to see: no user IDs, and nothing else from the account.
    return user && isRole(role) ? [{ name: user.name, email: user.email, role: ROLE_LABELS[role] }] : [];
  });
  return { members, nextOffset: rows.length > limit ? offset + limit : null };
}

/** "U & K Regnskap AS" becomes "u-k-regnskap-as". */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replaceAll("æ", "ae")
    .replaceAll("ø", "o")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // the accents NFKD split off, so å becomes a
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "office";
}
