import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadata, isApprovedMetadataUrl } from "../src/auth/client-metadata";
import { createAuth } from "../src/auth/create-auth";
import { refuseHttp } from "../src/https";
import { Browser, ORIGIN } from "./browser";
import { send } from "./mcp";

afterEach(() => vi.restoreAllMocks());

describe("fetching a client's metadata document", () => {
  const DOCUMENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  const answer = (status: number) =>
    vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status, headers: { Location: "https://claude.ai/elsewhere" } }));

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    const fetched = answer(status);
    await expect(fetchClientMetadata(DOCUMENT)).rejects.toThrow(`must not redirect (HTTP ${status})`);
    expect(fetched).toHaveBeenCalledTimes(1);
    // Otherwise the runtime would follow the redirect before we ever see it.
    expect((fetched.mock.calls[0]?.[0] as Request).redirect).toBe("manual");
  });

  it("lets 304 Not Modified through, with the header that asks for it", async () => {
    const fetched = answer(304);
    const response = await fetchClientMetadata(DOCUMENT, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
    expect((fetched.mock.calls[0]?.[0] as Request).headers.get("If-None-Match")).toBe('"v1"');
  });

  it("accepts only plain https addresses on approved hosts", () => {
    expect(isApprovedMetadataUrl(DOCUMENT)).toBe(true);
    for (const address of [
      "http://claude.ai/x",
      "https://claude.ai:8443/x",
      "https://user:pw@claude.ai/x",
      "https://claude.ai.evil.example/x",
      "https://evil.example/claude.ai",
      "https://169.254.169.254/x",
      "not a url",
    ]) {
      expect(isApprovedMetadataUrl(address), address).toBe(false);
    }
  });
});

describe("redirect addresses", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "http://evil.example/callback",
    "https://evil.example/callback#fragment",
    "https://user:pw@evil.example/callback",
  ])("can't be registered as %s", async (uri) => {
    const response = await new Browser().request("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Bad app", redirect_uris: [uri], token_endpoint_auth_method: "none" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("the secret", () => {
  it.each([undefined, "", "too short", "replace-with-32-or-more-random-characters"])("can't be %s", (secret) => {
    // Undefined is what the Worker reads if the secret was never set.
    expect(() => createAuth({ database: env.DB, baseURL: ORIGIN, secret: secret as string, registerCompany: async () => {} })).toThrow("BETTER_AUTH_SECRET");
  });

  it("gives production cookies that scripts can't read and http never carries", async () => {
    const auth = createAuth({ database: env.DB, baseURL: "https://notes.example", secret: env.BETTER_AUTH_SECRET, registerCompany: async () => {} });
    const { name, attributes } = (await auth.$context).authCookies.sessionToken;
    expect(name).toMatch(/^__Secure-/);
    expect(attributes).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax" });
  });
});

describe("plain http", () => {
  const LIVE = "https://notes.example";

  it("sends a browser to https, and refuses anything that carried data", () => {
    const page = refuseHttp(new Request("http://notes.example/sign-in?invite=abc"), LIVE);
    expect(page?.status).toBe(308);
    expect(page?.headers.get("Location")).toBe("https://notes.example/sign-in?invite=abc");
    expect(refuseHttp(new Request("http://notes.example/mcp", { method: "POST" }), LIVE)?.status).toBe(403);
  });

  it("lets https through, and http on localhost during development", () => {
    expect(refuseHttp(new Request("https://notes.example/mcp"), LIVE)).toBeUndefined();
    expect(refuseHttp(new Request("http://localhost:5173/sign-in"), "http://localhost:5173")).toBeUndefined();
  });
});

describe("CORS", () => {
  it("gives no other website permission to read an answer", async () => {
    const browser = new Browser();
    const Origin = "https://evil.example";
    const responses = [
      await browser.request("/mcp", { method: "OPTIONS", headers: { Origin, "Access-Control-Request-Method": "POST" } }),
      await browser.request("/mcp", { method: "POST", headers: { Origin } }),
      await browser.request("/api/auth/oauth2/token", { method: "POST", headers: { Origin } }),
      await browser.request("/office", { headers: { Origin } }),
      await send("tools/list"),
    ];
    for (const response of responses) expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    // The last one was a good request, so the check above isn't only about errors.
    expect(responses.at(-1)?.status).toBe(200);
  });
});
