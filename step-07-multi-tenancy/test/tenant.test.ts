import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import type { TenantContext } from "../src/tenant/context";
import { envelopeOf } from "../src/tenant/envelope";
import { tenantKey, tenantObjectName } from "../src/tenant/names";
import { callTool, send } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

const ctx: TenantContext = { orgId: "office-1", userId: "user-1", role: "admin", route: { tier: "shared", binding: "HYPERDRIVE" }, requestId: "request-1" };

describe("tenant names", () => {
  it("start with the company, so the same name in two companies is two entries", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:office-1:settings");
    expect(tenantKey(ctx, "rates", "2027")).toBe("org:office-1:rates:2027");
    expect(tenantKey({ orgId: "office-2" }, "settings")).not.toBe(tenantKey(ctx, "settings"));
  });

  it("give each user one object in each company", () => {
    expect(tenantObjectName(ctx)).toBe("org:office-1:user:user-1");
    expect(tenantObjectName({ ...ctx, orgId: "office-2" })).not.toBe(tenantObjectName(ctx));
    expect(tenantObjectName({ ...ctx, userId: "user-2" })).not.toBe(tenantObjectName(ctx));
  });

  it("refuse parts that could make two names look the same", () => {
    for (const part of ["", "a:b", ":"]) {
      expect(() => tenantKey(ctx, part), part).toThrow("can't be empty or contain a colon");
      expect(() => tenantKey({ orgId: part }, "settings"), part).toThrow();
      expect(() => tenantObjectName({ ...ctx, userId: part }), part).toThrow();
    }
  });
});

describe("the tenant envelope", () => {
  it("carries the company, user and request, but no role or database, which may change before the work runs", () => {
    expect(envelopeOf(ctx)).toEqual({ orgId: "office-1", userId: "user-1", requestId: "request-1" });
  });
});

/** Every tool, with input it accepts. tools.test.ts fails when a tool is added, so add it here too. */
const everyTool = (): [name: string, args: Record<string, unknown>][] => [
  ["describe_schema", {}],
  ["list_orders", {}],
  ["get_sales_summary", { group_by: "month" }],
  ["answer_business_question", { question: "average_order_value" }],
  ["compare_designs", { question: "monthly_revenue" }],
  ["list_company_members", {}],
  ["create_order", {
    request_id: crypto.randomUUID(), customer: "Alfa AS", order_date: "2026-07-01", lines: [{ product: "Books", quantity: 1 }],
  }],
];

const orderCount = (orgId: string) =>
  asOwner(async (client) => (await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n as number);

describe("crossing the line through any tool", () => {
  let kari: string;
  let per: string;
  beforeAll(async () => {
    kari = await connectAs("Kari Partner", "kari@tenant.example.com");
    per = await connectAs("Per Annen", "per@other.example.com");
    await loadTinyCompany(officeOf(kari));
    await loadTinyCompany(officeOf(per));
    await asOwner((client) => client.query("UPDATE customers SET name = 'SECRET ' || name WHERE org_id = $1", [officeOf(per)]));
  });

  it("knows every tool there is", async () => {
    const response = await send("tools/list", {}, kari);
    const listed = [...(await response.text()).matchAll(/"name":"([a-z_]+)","title"/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual(everyTool().map(([name]) => name).sort());
  });

  it("ignores or refuses an argument that names another company or user", async () => {
    const before = await orderCount(officeOf(per));
    const other = officeOf(per);
    const user = claimsOf(per).sub;
    for (const [name, args] of everyTool()) {
      const smuggled = { ...args, org_id: other, orgId: other, organizationId: other, company: other, user_id: user, userId: user, tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" };
      const reply = JSON.stringify(await callTool(name, smuggled, kari));
      expect(reply, name).not.toContain("SECRET");
      expect(reply, name).not.toContain("other.example.com");
    }
    expect(await orderCount(other)).toBe(before);
  });

  it("refuses a removed member's token in every tool, while their token for another company still works", async () => {
    // Kari joins Per's office, and connects a second time for it.
    const office = officeOf(per);
    await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values ('kari-at-per', ?, ?, 'admin', ?)")
      .bind(office, claimsOf(kari).sub, new Date().toISOString())
      .run();
    const kariAtPer = await signedLike(kari, { [ORG_CLAIM]: office });
    for (const [name, args] of everyTool()) {
      // The calls must work first, or the refusals below would prove nothing.
      const customer = name === "create_order" ? { customer: "SECRET Alfa AS" } : {};
      expect((await callTool(name, { ...args, ...customer }, kariAtPer)).result?.isError, name).toBeFalsy();
    }

    await env.DB.prepare("delete from member where id = 'kari-at-per'").run();
    const before = await orderCount(office);
    for (const [name, args] of everyTool()) {
      const response = await send("tools/call", { name, arguments: args }, kariAtPer);
      expect(response.status, name).toBe(403);
      expect(await response.text(), name).not.toContain("SECRET");
      expect((await callTool(name, args, kari)).result?.isError, `${name}, own company`).toBeFalsy();
    }
    expect(await orderCount(office)).toBe(before);
  });
});
