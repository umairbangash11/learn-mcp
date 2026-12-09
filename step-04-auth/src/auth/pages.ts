import { PAGES } from "./create-auth";

/**
 * The three small pages a person sees while connecting the server from Claude
 * or ChatGPT. Better Auth's authorization endpoint redirects the browser to
 * them with a signed `oauth_query` (the original OAuth request plus `sig`).
 *
 *   /sign-in         sign in, or create an account (which also creates a personal company)
 *   /choose-company  only for people in more than one company
 *   /consent         approve or deny the client's access
 *
 * They are plain HTML with one shared script (/auth/pages.js), so there is no
 * frontend build. The script sends each form to Better Auth's JSON API with
 * the signed query attached, then follows the redirect URL it gets back.
 */

// Strict browser rules for these pages: scripts and styles only from this
// Worker, no framing (so another site can't overlay a fake "Allow" button),
// and requests only back to this Worker.
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function page(name: string, title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom notes</title>
<link rel="stylesheet" href="/auth/pages.css">
<script src="/auth/pages.js" defer></script>
</head>
<body data-page="${name}">
<main>
<h1>${title}</h1>
${body}
<p class="error" id="error" role="alert" hidden></p>
</main>
</body>
</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS } });
}

const SIGN_IN = `
<p>Sign in to connect Stockroom notes to your AI assistant.</p>
<form id="sign-in">
  <label>Email <input name="email" type="email" autocomplete="username" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" required minlength="10"></label>
  <button type="submit">Sign in</button>
</form>
<details>
  <summary>New here? Create an account</summary>
  <form id="sign-up">
    <label>Name <input name="name" autocomplete="name" required maxlength="100"></label>
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password (at least 10 characters) <input name="password" type="password" autocomplete="new-password" required minlength="10"></label>
    <button type="submit">Create account</button>
  </form>
</details>`;

const CHOOSE_COMPANY = `
<p>You belong to more than one company. Which company is this connection for?</p>
<ul id="companies" class="choices"><li>Loading…</li></ul>`;

const CONSENT = `
<p><strong id="client">An application</strong> wants to use Stockroom notes as you, in <strong id="company">your company</strong>.</p>
<p>It is asking for:</p>
<ul id="scopes"></ul>
<div class="actions">
  <button type="button" id="allow">Allow</button>
  <button type="button" id="deny" class="secondary">Deny</button>
</div>`;

// Runs in the browser. Kept as plain JavaScript in a string so there's no build step.
const SCRIPT = `"use strict";
const SCOPE_TEXT = {
  openid: "Know who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it",
  notes: "Read, create and delete your notes",
};

// The signed OAuth request: the parameters Better Auth signed, plus the signature.
// Mirrors buildSignedOAuthQuery in @better-auth/oauth-provider's client plugin.
function signedOAuthQuery() {
  const params = new URLSearchParams(location.search);
  const names = new Set(params.getAll("ba_param"));
  if (!params.has("sig") || names.size === 0) return undefined;
  const signed = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) signed.append(key, value);
  }
  return signed.toString();
}

function showError(message) {
  const el = document.getElementById("error");
  el.textContent = message;
  el.hidden = false;
}

async function api(path, body) {
  const response = await fetch("/api/auth" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify({ ...body, oauth_query: signedOAuthQuery() }),
    credentials: "same-origin",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && (data.message || data.error_description || data.error)) || "Something went wrong (HTTP " + response.status + ").");
  return data;
}

// Better Auth answers with { redirect: true, url } when the OAuth flow should move on.
function follow(data, fallback) {
  if (data && data.url) location.assign(data.url);
  else showError(fallback);
}

function busy(form, on) {
  for (const el of form.querySelectorAll("button, input")) el.disabled = on;
}

function onSubmit(id, path, toBody) {
  const form = document.getElementById(id);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    busy(form, true);
    try {
      follow(await api(path, toBody(new FormData(form))), "Signed in. You can close this window and go back to your assistant.");
    } catch (error) {
      showError(error.message);
      busy(form, false);
    }
  });
}

async function chooseCompany() {
  const list = document.getElementById("companies");
  const companies = await api("/organization/list");
  list.replaceChildren();
  for (const company of companies) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = company.name;
    button.addEventListener("click", async () => {
      try {
        await api("/organization/set-active", { organizationId: company.id });
        follow(await api("/oauth2/continue", { postLogin: true }), "Couldn't continue the sign-in.");
      } catch (error) {
        showError(error.message);
      }
    });
    const item = document.createElement("li");
    item.append(button);
    list.append(item);
  }
}

async function consent() {
  const params = new URLSearchParams(location.search);
  const clientId = params.get("client_id") || "";
  // A CIMD client's ID is a URL; its host name is the clearest thing to show.
  let clientName = clientId;
  try { clientName = new URL(clientId).host; } catch {}
  document.getElementById("client").textContent = clientName || "An application";

  const scopes = document.getElementById("scopes");
  for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
    const item = document.createElement("li");
    item.textContent = SCOPE_TEXT[scope] || scope;
    scopes.append(item);
  }

  api("/organization/get-full-organization")
    .then((org) => { if (org && org.name) document.getElementById("company").textContent = org.name; })
    .catch(() => {});

  for (const [id, accept] of [["allow", true], ["deny", false]]) {
    document.getElementById(id).addEventListener("click", async () => {
      try {
        follow(await api("/oauth2/consent", { accept }), "Couldn't finish the approval.");
      } catch (error) {
        showError(error.message);
      }
    });
  }
}

const which = document.body.dataset.page;
if (which === "sign-in") {
  onSubmit("sign-in", "/sign-in/email", (f) => ({ email: f.get("email"), password: f.get("password") }));
  onSubmit("sign-up", "/sign-up/email", (f) => ({ name: f.get("name"), email: f.get("email"), password: f.get("password") }));
} else if (which === "choose-company") {
  chooseCompany().catch((error) => showError(error.message));
} else if (which === "consent") {
  consent().catch((error) => showError(error.message));
}
`;

const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; display: grid; place-items: start center; min-height: 100vh; }
main { width: min(26rem, 100% - 2rem); margin-top: 10vh; }
h1 { font-size: 1.4rem; }
form, .actions { display: grid; gap: .75rem; margin-block: 1rem; }
label { display: grid; gap: .25rem; }
input, button { font: inherit; padding: .55rem .7rem; border-radius: .4rem; }
input { border: 1px solid #8888; }
button { border: 0; background: #2563eb; color: #fff; cursor: pointer; }
button.secondary { background: #8884; color: inherit; }
button:disabled { opacity: .6; }
.choices { list-style: none; padding: 0; display: grid; gap: .5rem; }
.choices button { width: 100%; }
.error { color: #dc2626; }
`;

/** Returns a response for one of the sign-in pages or their assets, or null if the path isn't one. */
export function authPage(request: Request): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const { pathname } = new URL(request.url);
  switch (pathname) {
    case PAGES.signIn:
      return page("sign-in", "Sign in", SIGN_IN);
    case PAGES.chooseCompany:
      return page("choose-company", "Choose a company", CHOOSE_COMPANY);
    case PAGES.consent:
      return page("consent", "Allow access?", CONSENT);
    case "/auth/pages.js":
      return new Response(SCRIPT, { headers: { "Content-Type": "text/javascript; charset=utf-8", ...SECURITY_HEADERS } });
    case "/auth/pages.css":
      return new Response(STYLE, { headers: { "Content-Type": "text/css; charset=utf-8", ...SECURITY_HEADERS } });
    default:
      return null;
  }
}
