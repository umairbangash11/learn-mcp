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
 */
export async function createPersonalOffice(ctx: AuthContext, userId: string): Promise<string> {
  const { adapter, internalAdapter } = ctx;
  const user = await internalAdapter.findUserById(userId);
  const slug = `personal-${userId.toLowerCase()}`;
  const createdAt = new Date();

  const office =
    (await adapter.findOne<{ id: string }>({ model: "organization", where: [{ field: "slug", value: slug }] })) ??
    (await adapter.create<Record<string, unknown>, { id: string }>({
      model: "organization",
      data: { name: `${user?.name ?? "My"} (personal office)`, slug, createdAt },
    }));
  await adapter.create({
    model: "member",
    data: { organizationId: office.id, userId, role: "admin" satisfies Role, createdAt },
  });
  return office.id;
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
