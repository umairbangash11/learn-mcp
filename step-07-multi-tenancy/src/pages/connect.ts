import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "../auth/create-auth";
import { callAuth, messageOf, redirect } from "./auth-call";
import { errorText, type Html, html, page } from "./html";

/**
 * The pages a person sees while connecting Claude or ChatGPT: sign in (or sign
 * up), choose an office, then allow or refuse. Better Auth sends the browser
 * from page to page with the signed OAuth request in the address, and each page
 * hands that request back untouched as `oauth_query`.
 */

const INVITATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

function oauthQuery(url: URL): string | undefined {
  return url.searchParams.has("sig") ? url.search.slice(1) : undefined;
}

/** Where to go after signing in outside OAuth. Only our own pages, never an address from the URL. */
function afterSignIn(url: URL): string {
  const invitation = url.searchParams.get("invite");
  return invitation && INVITATION_ID.test(invitation) ? `/invite/${invitation}` : "/office";
}

/** Tells someone who came from an invite link which account to use. */
function invitationHint(url: URL): Html | false {
  return (
    url.searchParams.has("invite") &&
    html`<p>To open your invitation, use the email address it was made for.</p>`
  );
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function signInPage(url: URL, error?: string, email = ""): Response {
  return page(
    "Sign in",
    html`${errorText(error)}
${invitationHint(url)}
<form method="post">
<label>Email <input name="email" type="email" autocomplete="username" required value="${email}"></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button>Sign in</button>
</form>
<p>New here? <a href="/sign-up${url.search}">Create an account</a></p>`,
    error ? 400 : 200,
  );
}

function signUpPage(url: URL, error?: string, name = "", email = ""): Response {
  return page(
    "Create an account",
    html`${errorText(error)}
${invitationHint(url)}
<form method="post">
<label>Your name <input name="name" autocomplete="name" required maxlength="100" value="${name}"></label>
<label>Email <input name="email" type="email" autocomplete="username" required value="${email}"></label>
<label>Password (at least 12 characters)
<input name="password" type="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>
<button>Create account</button>
</form>
<p>Have an account? <a href="/sign-in${url.search}">Sign in</a></p>`,
    error ? 400 : 200,
  );
}

export async function signIn(auth: Auth, request: Request, url: URL): Promise<Response> {
  if (request.method === "GET") return signInPage(url);
  const form = await request.formData();
  const email = field(form, "email");
  const result = await callAuth(auth, request, "/sign-in/email", {
    email,
    password: field(form, "password"),
    oauth_query: oauthQuery(url),
  });
  if (!result.ok) return signInPage(url, messageOf(result), email);
  return redirect(result.data.url ?? afterSignIn(url), result.cookies);
}

export async function signUp(auth: Auth, request: Request, url: URL): Promise<Response> {
  if (request.method === "GET") return signUpPage(url);
  const form = await request.formData();
  const name = field(form, "name").trim();
  const email = field(form, "email");
  if (name === "" || name.length > 100) return signUpPage(url, "Enter your name, up to 100 characters.", name, email);
  const result = await callAuth(auth, request, "/sign-up/email", {
    name,
    email,
    password: field(form, "password"),
    oauth_query: oauthQuery(url),
  });
  if (!result.ok) return signUpPage(url, messageOf(result), name, email);
  return redirect(result.data.url ?? afterSignIn(url), result.cookies);
}

export async function selectOffice(auth: Auth, request: Request, url: URL): Promise<Response> {
  const { headers } = request;
  if (!(await auth.api.getSession({ headers }))) return redirect(`/sign-in${url.search}`);

  let error: string | undefined;
  if (request.method === "POST") {
    const organizationId = field(await request.formData(), "organizationId");
    // Better Auth refuses an office the person doesn't belong to.
    const chosen = await callAuth(auth, request, "/organization/set-active", { organizationId });
    const next = chosen.ok
      ? await callAuth(auth, request, "/oauth2/continue", { postLogin: true, oauth_query: oauthQuery(url) })
      : chosen;
    if (next.ok && next.data.url) return redirect(next.data.url, [...chosen.cookies, ...next.cookies]);
    error = messageOf(next);
  }

  const offices = await auth.api.listOrganizations({ headers });
  return page(
    "Choose an office",
    html`${errorText(error)}
<p>The app you are connecting will work in this office only. To use another one, connect again.</p>
<form method="post">
${offices.map((o) => html`<label><input type="radio" name="organizationId" value="${o.id}" required> ${o.name}</label>`)}
<button>Continue</button>
</form>`,
    error ? 400 : 200,
  );
}

/** Returns the OAuth request in the address, or null if it was changed or has expired. */
async function verifiedRequest(auth: Auth, url: URL): Promise<URLSearchParams | null> {
  const query = oauthQuery(url);
  const { secret } = await auth.$context;
  return query && (await verifyOAuthQueryParams(query, secret)) ? url.searchParams : null;
}

/** The host a person can recognise, or the whole address for a desktop app's own scheme. */
function hostOf(address: string): string {
  return URL.canParse(address) ? new URL(address).host || address : address;
}

export async function consent(auth: Auth, request: Request, url: URL): Promise<Response> {
  const oauth = await verifiedRequest(auth, url);
  if (!oauth) return page("This request has expired", html`<p>Go back to your AI app and connect again.</p>`, 400);

  const { headers } = request;
  const session = await auth.api.getSession({ headers });
  if (!session) return redirect(`/sign-in${url.search}`);
  const offices = await auth.api.listOrganizations({ headers });
  const office = offices.find((o) => o.id === session.session.activeOrganizationId);
  if (!office) return redirect(`/select-office${url.search}`);

  let error: string | undefined;
  if (request.method === "POST") {
    const form = await request.formData();
    // Another tab may have switched office since this page was shown. Never
    // give access to an office other than the one the person saw.
    if (field(form, "organizationId") !== office.id) {
      error = "Your chosen office changed. Check the office below and answer again.";
    } else {
      const accept = field(form, "answer") === "allow";
      const result = await callAuth(auth, request, "/oauth2/consent", { accept, oauth_query: oauthQuery(url) });
      if (result.ok && result.data.url) return redirect(result.data.url, result.cookies);
      error = messageOf(result);
    }
  }

  const clientId = oauth.get("client_id") ?? "";
  const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers });
  // The app chose its own name, so the hosts are what a person should check.
  const identity = URL.canParse(clientId) ? html`<li>Identified by: <strong>${hostOf(clientId)}</strong></li>` : undefined;
  return page(
    "Allow access?",
    html`${errorText(error)}
<p>An app calling itself <strong>${client.client_name ?? "(no name)"}</strong> wants to connect as ${session.user.email}.</p>
<ul>
${identity}
<li>Sends you back to: <strong>${hostOf(oauth.get("redirect_uri") ?? "")}</strong></li>
<li>Office: <strong>${office.name}</strong></li>
</ul>
<p>It will be able to read this office's sales, clients and prices, and to record new orders. It can't change or delete an order, a client or a price. It can also see the office's settings, and the names of your other offices.</p>
<p>If you are a partner, it can also see your list of staff, change the office's settings, and invite or remove people.</p>
<form method="post">
<input type="hidden" name="organizationId" value="${office.id}">
<button name="answer" value="allow">Allow</button>
<button name="answer" value="deny">Don't allow</button>
</form>`,
    error ? 400 : 200,
  );
}
