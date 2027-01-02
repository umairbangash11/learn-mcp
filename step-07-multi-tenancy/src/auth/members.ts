import type { AuthContext } from "better-auth";
import { isRole, listMemberships, ROLE_LABELS, type Role } from "./offices";

/**
 * Inviting and removing people, for the MCP tools. Better Auth's own endpoints for this
 * need a browser session, and a tool call has an OAuth token instead. So these write
 * through Better Auth's database adapter, and nothing here checks the caller's role:
 * the tool must do that first. `orgId` always comes from the tenant context.
 */

export const INVITATION_HOURS = 48;
/** Enough for an office, and it stops an app from making links without end. */
const MAX_PENDING = 100;

export interface Company {
  name: string;
  role: (typeof ROLE_LABELS)[Role];
  /** Whether this connection works in this company. */
  current: boolean;
}

/** Every company the user belongs to right now. Names only, no IDs. */
export async function listCompanies(ctx: AuthContext, userId: string, currentOrgId: string): Promise<Company[]> {
  const memberships = await listMemberships(ctx, userId);
  const offices = await ctx.adapter.findMany<{ id: string; name: string }>({
    model: "organization",
    where: [{ field: "id", operator: "in", value: memberships.map((m) => m.organizationId) }],
  });
  const names = new Map(offices.map((o) => [o.id, o.name]));
  return memberships.flatMap(({ organizationId, role }) => {
    const name = names.get(organizationId);
    return name !== undefined && isRole(role) ? [{ name, role: ROLE_LABELS[role], current: organizationId === currentOrgId }] : [];
  });
}

interface Invitation {
  id: string;
  email: string;
  inviterId: string;
}

function pendingInvitations({ adapter }: AuthContext, orgId: string): Promise<Invitation[]> {
  return adapter.findMany<Invitation>({
    model: "invitation",
    where: [{ field: "organizationId", value: orgId }, { field: "status", value: "pending" }],
    limit: 1000,
  });
}

async function cancel({ adapter }: AuthContext, invitations: Invitation[]): Promise<void> {
  for (const { id } of invitations) {
    await adapter.update({ model: "invitation", where: [{ field: "id", value: id }], update: { status: "canceled" } });
  }
}

/** The person's membership in this office, if they have one. */
async function findMember(ctx: AuthContext, orgId: string, email: string) {
  const user = (await ctx.internalAdapter.findUserByEmail(email))?.user;
  const member = user && (await listMemberships(ctx, user.id)).find((m) => m.organizationId === orgId);
  return user && member ? { userId: user.id, name: user.name } : null;
}

/** Makes an invitation and returns its ID. Inviting someone again makes the earlier link stop working. */
export async function createInvitation(
  ctx: AuthContext,
  { orgId, inviterId, email, role }: { orgId: string; inviterId: string; email: string; role: Role },
): Promise<{ id: string } | { problem: "already a member" | "too many invitations" }> {
  if (await findMember(ctx, orgId, email)) return { problem: "already a member" };
  const pending = await pendingInvitations(ctx, orgId);
  const earlier = pending.filter((i) => i.email === email);
  if (pending.length - earlier.length >= MAX_PENDING) return { problem: "too many invitations" };
  await cancel(ctx, earlier);
  const now = Date.now();
  return ctx.adapter.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: {
      organizationId: orgId, email, role, status: "pending", inviterId,
      createdAt: new Date(now), expiresAt: new Date(now + INVITATION_HOURS * 3_600_000),
    },
  });
}

/**
 * Takes someone out of the office. Their next call is refused, because every request
 * reads the membership. Nobody can remove themselves, so the partner who does this
 * always stays, and the office keeps a partner.
 */
export async function removeFromOffice(
  ctx: AuthContext,
  { orgId, callerId, email }: { orgId: string; callerId: string; email: string },
): Promise<{ name: string } | { problem: "not a member" | "yourself" }> {
  const member = await findMember(ctx, orgId, email);
  // The same answer whether the address has an account elsewhere or none at all.
  if (!member) return { problem: "not a member" };
  if (member.userId === callerId) return { problem: "yourself" };
  await ctx.adapter.deleteMany({
    model: "member",
    where: [{ field: "organizationId", value: orgId }, { field: "userId", value: member.userId }],
  });
  // Otherwise they could come back with a link they were sent, or one they made for a friend.
  const links = (await pendingInvitations(ctx, orgId)).filter((i) => i.email === email || i.inviterId === member.userId);
  await cancel(ctx, links);
  return { name: member.name };
}
