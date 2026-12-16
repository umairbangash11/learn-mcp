import { applyD1Migrations, env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Browser, locationOf, ORIGIN } from "./browser";

const CALLBACK = "http://127.0.0.1:4321/callback";
const ORG_CLAIM = "urn:learn-mcp:org_id";

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function claimsOf(jwt: string): Record<string, unknown> {
  return JSON.parse(atob((jwt.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/")));
}

/** An AI app: registers itself (DCR), then says which address to open in the person's browser. */
async function startConnecting() {
  // The app calls the server directly, without the person's cookies.
  const app = new Browser();
  const registration = await app.request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Test app", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
  expect(registration.status).toBeLessThan(300);
  const { client_id } = await registration.json<{ client_id: string }>();

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    scope: "mcp:tools offline_access",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const token = (fields: Record<string, string>) =>
    app.request("/api/auth/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({ client_id, resource: `${ORIGIN}/mcp`, ...fields }),
    });
  return {
    authorizePath: `/api/auth/oauth2/authorize?${query}`,
    refresh: (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token }),
    exchange: (code: string) =>
      token({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: verifier }),
  };
}

/** Presses Allow on the consent page, for the office that page shows. */
async function allow(browser: Browser, consentUrl: URL): Promise<URL> {
  const path = consentUrl.pathname + consentUrl.search;
  const shown = await (await browser.request(path)).text();
  const organizationId = /name="organizationId" value="([^"]+)"/.exec(shown)?.[1] ?? "";
  return locationOf(await browser.submit(path, { organizationId, answer: "allow" }));
}

async function officesOf(email: string): Promise<{ id: string; name: string; role: string }[]> {
  const { results } = await env.DB.prepare(
    `select o.id, o.name, m.role from member m
     join organization o on o.id = m.organizationId join user u on u.id = m.userId
     where u.email = ? order by m.createdAt`,
  ).bind(email).all<{ id: string; name: string; role: string }>();
  return results;
}

describe("discovery", () => {
  it("leads a client from the MCP address to the sign-in server", async () => {
    const browser = new Browser();
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      expect(await (await browser.request(path)).json()).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [`${ORIGIN}/api/auth`],
        scopes_supported: ["mcp:tools"],
      });
    }
    const server = await (await browser.request("/.well-known/oauth-authorization-server/api/auth")).json();
    expect(server).toMatchObject({
      issuer: `${ORIGIN}/api/auth`,
      client_id_metadata_document_supported: true,
      registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
      code_challenge_methods_supported: ["S256"],
      // Claude uses its metadata document only when "none" is listed.
      token_endpoint_auth_methods_supported: expect.arrayContaining(["none", "private_key_jwt"]),
    });
  });

  it("keeps Better Auth's other addresses closed", async () => {
    const browser = new Browser();
    await browser.signUp("Closed Case", "closed@example.com");
    for (const path of ["organization/get-full-organization", "organization/list-members", "token", "get-session"]) {
      expect((await browser.request(`/api/auth/${path}`)).status).toBe(404);
    }
  });
});

describe("signing in", () => {
  it("creates one personal office on the first sign-in, with the user as its partner", async () => {
    const email = "ingrid@example.com";
    expect(locationOf(await new Browser().signUp("Ingrid Solberg", email)).pathname).toBe("/office");
    const again = await new Browser().submit("/sign-in", { email, password: "correct horse battery" });
    expect(locationOf(again).pathname).toBe("/office");
    expect(await officesOf(email)).toEqual([
      { id: expect.any(String), name: "Ingrid Solberg (personal office)", role: "admin" },
    ]);
  });

  it("refuses a wrong password, and forms sent from another site", async () => {
    const browser = new Browser();
    const wrong = await browser.submit("/sign-in", { email: "ingrid@example.com", password: "not the password" });
    expect(wrong.status).toBe(400);
    const foreign = await browser.submit("/sign-in", { email: "x@example.com", password: "x" }, "https://evil.example");
    expect(foreign.status).toBe(403);
  });
});

describe("connecting an AI app", () => {
  it("signs in, asks for consent, and issues a token for this server and office only", async () => {
    const browser = new Browser();
    const client = await startConnecting();
    const signIn = locationOf(await browser.request(client.authorizePath));
    expect(signIn.pathname).toBe("/sign-in");

    const consent = locationOf(await browser.signUp("Amund Lie", "amund@example.com", signIn.search));
    expect(consent.pathname).toBe("/consent");
    const callback = await allow(browser, consent);
    expect(callback.origin + callback.pathname).toBe(CALLBACK);
    expect(callback.searchParams.get("state")).toBe("state-1");

    const response = await client.exchange(callback.searchParams.get("code") ?? "");
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string; refresh_token: string }>();
    const [office] = await officesOf("amund@example.com");
    const claims = claimsOf(tokens.access_token);
    expect(claims).toMatchObject({ iss: `${ORIGIN}/api/auth`, [ORG_CLAIM]: office?.id });
    expect([claims.aud].flat()).toEqual([`${ORIGIN}/mcp`]);

    // Once the person is no longer in the office, the app can't renew its access.
    await env.DB.prepare("delete from member where organizationId = ?").bind(office?.id).run();
    expect((await client.refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("refuses a consent request that was changed on the way", async () => {
    const browser = new Browser();
    const client = await startConnecting();
    const signIn = locationOf(await browser.request(client.authorizePath));
    const consent = locationOf(await browser.signUp("Tuva Berg", "tuva@example.com", signIn.search));
    consent.searchParams.set("redirect_uri", "https://evil.example/callback");
    expect((await browser.request(consent.pathname + consent.search)).status).toBe(400);
  });
});

describe("offices", () => {
  it("lets a partner rename the office and invite a bookkeeper, who then chooses it when connecting", async () => {
    const partner = new Browser();
    await partner.signUp("Kari Partner", "kari@example.com");
    const [office] = await officesOf("kari@example.com");
    const organizationId = office?.id ?? "";

    // The & must reach the page escaped, and the database as typed.
    const name = "Fjordlys & Co Regnskap AS";
    const renamed = await (await partner.submit("/office", { action: "rename", organizationId, name })).text();
    expect(renamed).toContain("Fjordlys &amp; Co Regnskap AS");
    const invite = { action: "invite", organizationId, email: "ola@example.com", role: "member" };
    const invited = await (await partner.submit("/office", invite)).text();
    const link = /http:\/\/localhost(\/invite\/[\w-]+)/.exec(invited)?.[1] ?? "";
    expect(link).not.toBe("");

    // Someone else who gets hold of the link can't use it.
    const stranger = new Browser();
    await stranger.signUp("Stranger", "stranger@example.com");
    expect((await stranger.request(link)).status).toBe(404);
    expect((await stranger.submit(link, {})).status).toBe(400);

    const bookkeeper = new Browser();
    const toSignIn = locationOf(await bookkeeper.request(link));
    expect(locationOf(await bookkeeper.signUp("Ola Bokholder", "ola@example.com", toSignIn.search)).pathname).toBe(link);
    expect(locationOf(await bookkeeper.submit(link, {})).pathname).toBe("/office");
    expect((await officesOf("ola@example.com")).map((o) => [o.name, o.role])).toEqual([
      ["Ola Bokholder (personal office)", "admin"],
      [name, "member"],
    ]);

    // A bookkeeper can't rename the office or invite people, even by sending the form.
    await bookkeeper.submit("/office", { action: "rename", organizationId, name: "Taken over" });
    const refused = await (await bookkeeper.submit("/office", { ...invite, email: "friend@example.com" })).text();
    expect(refused).not.toContain("/invite/");
    expect((await officesOf("kari@example.com"))[0]?.name).toBe(name);

    // With two offices, connecting stops at the office page, and the token carries the choice.
    const client = await startConnecting();
    const choose = locationOf(await bookkeeper.request(client.authorizePath));
    expect(choose.pathname).toBe("/select-office");
    const path = choose.pathname + choose.search;
    const [strangers] = await officesOf("stranger@example.com");
    expect((await bookkeeper.submit(path, { organizationId: strangers?.id ?? "" })).status).toBe(400);
    const consent = locationOf(await bookkeeper.submit(path, { organizationId }));
    expect(consent.pathname).toBe("/consent");
    const callback = await allow(bookkeeper, consent);
    const response = await client.exchange(callback.searchParams.get("code") ?? "");
    const { access_token } = await response.json<{ access_token: string }>();
    expect(claimsOf(access_token)[ORG_CLAIM]).toBe(organizationId);
  });
});

describe("Client ID Metadata Documents", () => {
  afterEach(() => vi.restoreAllMocks());

  // Copies of the two published documents (December 2026), without their logos.
  const DOCUMENTS = [
    {
      client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      client_name: "Claude",
      client_uri: "https://claude.ai",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    {
      client_id: "https://chatgpt.com/oauth/client.json",
      client_name: "ChatGPT",
      client_uri: "https://chatgpt.com/",
      redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "RS256",
      jwks_uri: "https://chatgpt.com/oauth/jwks.json",
    },
  ];

  function authorize(clientId: string, redirectUri: string): Promise<Response> {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "mcp:tools offline_access",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
    });
    return new Browser().request(`/api/auth/oauth2/authorize?${query}`, { headers: { "Sec-Fetch-Mode": "navigate" } });
  }

  it.each(DOCUMENTS)("accepts $client_name by its document, without registration", async (document) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(document));
    const response = await authorize(document.client_id, document.redirect_uris[0] ?? "");
    expect(locationOf(response).pathname).toBe("/sign-in");
  });

  it("never fetches a document from a host we haven't approved", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    expect((await authorize("https://evil.example/client.json", "https://evil.example/cb")).status).toBe(400);
    expect(fetched).not.toHaveBeenCalled();
  });
});
