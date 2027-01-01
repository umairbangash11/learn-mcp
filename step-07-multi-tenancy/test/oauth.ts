import { expect } from "vitest";
import { getAuth } from "../src/auth";
import { Browser, locationOf, ORIGIN } from "./browser";

export const CALLBACK = "http://127.0.0.1:4321/callback";

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** An AI app: registers itself (DCR), then says which address to open in the person's browser. */
export async function startConnecting() {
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
export async function allow(browser: Browser, consentUrl: URL): Promise<URL> {
  const path = consentUrl.pathname + consentUrl.search;
  const shown = await (await browser.request(path)).text();
  const organizationId = /name="organizationId" value="([^"]+)"/.exec(shown)?.[1] ?? "";
  return locationOf(await browser.submit(path, { organizationId, answer: "allow" }));
}

/**
 * Signs a new person up and connects an app as them, through the same pages
 * and endpoints Claude uses. Returns the access token the app gets.
 */
export async function connectAs(name: string, email: string): Promise<string> {
  const browser = new Browser();
  const client = await startConnecting();
  const signIn = locationOf(await browser.request(client.authorizePath));
  const consent = locationOf(await browser.signUp(name, email, signIn.search));
  const callback = await allow(browser, consent);
  const response = await client.exchange(callback.searchParams.get("code") ?? "");
  expect(response.status).toBe(200);
  return (await response.json<{ access_token: string }>()).access_token;
}

export function claimsOf(jwt: string): Record<string, unknown> {
  return JSON.parse(atob((jwt.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/")));
}

/** Copies a token with some claims changed, signed with the server's real key. Undefined removes a claim. */
export async function signedLike(token: string, changes: Record<string, unknown>): Promise<string> {
  const payload = { ...claimsOf(token), ...changes };
  return (await getAuth().api.signJWT({ body: { payload } })).token;
}
