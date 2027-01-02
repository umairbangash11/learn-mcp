import type { Auth } from "../auth/create-auth";
import { contextOf, isRole, listMemberships, ROLE_LABELS, slugify } from "../auth/offices";
import { callAuth, messageOf, redirect } from "./auth-call";
import { errorText, type Html, html, page } from "./html";

/**
 * Where a partner names the office and invites staff. Better Auth checks the
 * role on every change; the page only hides forms a bookkeeper couldn't use.
 */

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

async function rename(auth: Auth, request: Request, form: FormData): Promise<Html | false> {
  const name = field(form, "name");
  if (name === "" || name.length > 100) return errorText("Enter an office name, up to 100 characters.");
  const organizationId = field(form, "organizationId");
  const update = (slug: string) =>
    callAuth(auth, request, "/organization/update", { organizationId, data: { name, slug } });

  const slug = slugify(name);
  let result = await update(slug);
  // Two offices may share a name, but not a slug: try once more with a random ending.
  if (!result.ok) result = await update(`${slug}-${crypto.randomUUID().slice(0, 8)}`);
  return result.ok ? html`<p role="status">Saved.</p>` : errorText(messageOf(result));
}

async function invite(auth: Auth, request: Request, url: URL, form: FormData): Promise<Html | false> {
  const role = field(form, "role");
  if (!isRole(role)) return errorText("Choose bookkeeper or partner.");
  const email = field(form, "email");
  const organizationId = field(form, "organizationId");
  const result = await callAuth(auth, request, "/organization/invite-member", { organizationId, email, role });
  if (!result.ok || !result.data.id) return errorText(messageOf(result));
  return html`<p role="status">Send this link to ${email} yourself. It works for 48 hours, and only for an account with that email address, once Stockroom has confirmed that the address is theirs:</p>
<p><code>${url.origin}/invite/${result.data.id}</code></p>`;
}

export async function office(auth: Auth, request: Request, url: URL): Promise<Response> {
  const { headers } = request;
  const session = await auth.api.getSession({ headers });
  if (!session) return redirect("/sign-in");

  let notice: Html | false = false;
  if (request.method === "POST") {
    const form = await request.formData();
    const action = field(form, "action");
    if (action === "sign-out") {
      const result = await callAuth(auth, request, "/sign-out", {});
      return redirect("/sign-in", result.cookies);
    }
    if (action === "rename") notice = await rename(auth, request, form);
    if (action === "invite") notice = await invite(auth, request, url, form);
  }

  const offices = await auth.api.listOrganizations({ headers });
  const memberships = await listMemberships(await contextOf(auth), session.user.id);
  const sections = offices.map((o) => {
    const role = memberships.find((m) => m.organizationId === o.id)?.role;
    const forms = html`<form method="post">
<input type="hidden" name="organizationId" value="${o.id}">
<label>Office name <input name="name" required maxlength="100" value="${o.name}"></label>
<button name="action" value="rename">Save name</button>
</form>
<form method="post">
<input type="hidden" name="organizationId" value="${o.id}">
<label>Invite by email <input name="email" type="email" required></label>
<label>As <select name="role"><option value="member">Bookkeeper</option><option value="admin">Partner</option></select></label>
<button name="action" value="invite">Create invite link</button>
</form>`;
    return html`<section>
<h2>${o.name}</h2>
<p>You are a ${isRole(role) ? ROLE_LABELS[role] : "member"} here.</p>
${role === "admin" && forms}
</section>`;
  });

  return page(
    "Your office",
    html`${notice}
<p>Signed in as ${session.user.email}.</p>
${sections}
<section><form method="post"><p><button name="action" value="sign-out">Sign out</button></p></form></section>`,
  );
}

export async function invitation(auth: Auth, request: Request, url: URL): Promise<Response> {
  const { headers } = request;
  const id = url.pathname.slice("/invite/".length);
  const signIn = `/sign-in?invite=${encodeURIComponent(id)}`;
  const session = await auth.api.getSession({ headers });
  if (!session) return redirect(signIn);

  if (request.method === "POST") {
    if (field(await request.formData(), "action") === "switch-account") {
      const result = await callAuth(auth, request, "/sign-out", {});
      return redirect(signIn, result.cookies);
    }
    const result = await callAuth(auth, request, "/organization/accept-invitation", { invitationId: id });
    if (result.ok) return redirect("/office", result.cookies);
    return page("Invitation", errorText(messageOf(result)) || html``, 400);
  }

  // Says nothing about the invitation: until the address is proven, this could be anyone.
  if (!session.user.emailVerified) {
    return page(
      "Your email address isn't confirmed yet",
      html`<p>You are signed in as <strong>${session.user.email}</strong>. Before you can open an invitation, we must know that this address is really yours.</p>
<p>This server can't send email yet. Ask the person who invited you to have Stockroom confirm your address, then open this link again.</p>
<form method="post"><button name="action" value="switch-account">Use another account</button></form>`,
      403,
    );
  }

  // Better Auth shows an invitation only to the account it was made for.
  const found = await auth.api.getInvitation({ query: { id }, headers }).catch(() => null);
  if (!found) {
    return page(
      "This invitation isn't for this account",
      html`<p>You are signed in as <strong>${session.user.email}</strong>. If the invitation was made for another email address, sign in with that one:</p>
<form method="post"><button name="action" value="switch-account">Use another account</button></form>
<p>If this is the right address, the invitation has expired or was already used. Ask the partner for a new link, or <a href="/office">see your office</a>.</p>`,
      404,
    );
  }
  const role = isRole(found.role) ? ROLE_LABELS[found.role] : "member";
  return page(
    "Join an office",
    html`<p>${found.inviterEmail} invites you to join <strong>${found.organizationName}</strong> as a ${role}.</p>
<form method="post"><button name="action" value="join">Join</button></form>`,
  );
}
