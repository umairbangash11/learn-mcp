import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getAuth } from "../src/auth";
import { callerFrom } from "../src/auth/caller";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { protectMcp } from "../src/auth/protect-mcp";
import { Browser, ORIGIN } from "./browser";
import { mcpRequest, readReply, send, type ToolResult } from "./mcp";
import { claimsOf, connectAs } from "./oauth";

let token: string;
let claims: Record<string, unknown>;

beforeAll(async () => {
  token = await connectAs("Kari Nordmann", "kari@example.com");
  claims = claimsOf(token);
});

/** A token signed with the server's real key, with some claims changed. Undefined removes one. */
async function signed(changes: Record<string, unknown>): Promise<string> {
  const payload = { ...claims, ...changes };
  return (await getAuth().api.signJWT({ body: { payload } })).token;
}

describe("a request without a good token", () => {
  it("gets a 401 that leads to the sign-in server", async () => {
    const response = await send("tools/list", {}, null);
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('scope="mcp:tools"');
    // No token was sent, so the server mustn't claim one was bad.
    expect(challenge).not.toContain("error=");

    // Follow the address, as Claude does.
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? "";
    expect(metadataUrl).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(await (await new Browser().request(metadataUrl)).json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [`${ORIGIN}/api/auth`],
    });
  });

  it("is refused when the token is forged, expired, or made for something else", async () => {
    // First prove that a token signed this way works, so the refusals below mean something.
    expect((await send("tools/list", {}, await signed({}))).status).toBe(200);

    const [header, payload, signature = ""] = token.split(".");
    const now = Math.floor(Date.now() / 1000);
    const bad: Record<string, string> = {
      "not a token": "hello",
      "wrong signature": `${header}.${payload}.${signature.split("").reverse().join("")}`,
      "changed office, old signature": `${header}.${btoa(JSON.stringify({ ...claims, [ORG_CLAIM]: "other" })).replaceAll("=", "")}.${signature}`,
      expired: await signed({ iat: now - 7200, exp: now - 3600 }),
      "another server's audience": await signed({ aud: "https://other.example/mcp" }),
      "another issuer": await signed({ iss: "https://other.example" }),
    };
    for (const [why, value] of Object.entries(bad)) {
      const response = await send("tools/list", {}, value);
      expect(response.status, why).toBe(401);
      expect(response.headers.get("WWW-Authenticate"), why).toContain("resource_metadata=");
    }
  });

  it("gets a 403 naming the missing scope when the token lacks mcp:tools", async () => {
    const response = await send("tools/list", {}, await signed({ scope: "offline_access" }));
    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
  });

  it("is refused when the token names no office", async () => {
    expect((await send("tools/list", {}, await signed({ [ORG_CLAIM]: undefined }))).status).toBe(403);
  });
});

describe("the caller inside a tool", () => {
  // The same protection as src/index.ts, around a tool that reports who is calling.
  const probe = createMcpHandler(({ authInfo }) => {
    const caller = callerFrom(authInfo);
    const server = new McpServer({ name: "probe", version: "1.0.0" });
    server.registerTool("who", { inputSchema: z.looseObject({}) }, async () => ({
      content: [],
      structuredContent: { ...caller, authInfoHasToken: authInfo?.token !== "" },
    }));
    return server;
  });

  async function who(args: Record<string, unknown> = {}): Promise<unknown> {
    const request = mcpRequest("tools/call", { name: "who", arguments: args }, token);
    const response = await protectMcp(getAuth(), request, probe);
    if (response.status !== 200) return response.status;
    return (await readReply<ToolResult>(response)).result?.structuredContent;
  }

  it("is the signed-in user, their chosen office and their role, whatever the arguments say", async () => {
    const expected = { userId: claims.sub, orgId: claims[ORG_CLAIM], role: "admin", authInfoHasToken: false };
    expect(await who()).toEqual(expected);
    expect(await who({ userId: "someone-else", orgId: "another-office", role: "member" })).toEqual(expected);
  });

  it("has the current role on every request, and is refused once removed, with the same token", async () => {
    const orgId = claims[ORG_CLAIM];
    await env.DB.prepare("update member set role = 'member' where organizationId = ?").bind(orgId).run();
    expect(await who()).toMatchObject({ role: "member" });

    await env.DB.prepare("delete from member where organizationId = ?").bind(orgId).run();
    expect(await who()).toBe(403);
    expect((await send("tools/list", {}, token)).status).toBe(403);
  });

  it("is required: the server refuses to be built without one", () => {
    expect(() => callerFrom(undefined)).toThrow("without a verified caller");
  });
});
