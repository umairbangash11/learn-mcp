import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { QUESTION_NAMES } from "../src/sales/questions";
import { SUMMARY_GROUPS } from "../src/sales/summaries";
import { COMPARABLE_QUESTIONS } from "../src/sales/spreadsheet";
import { callToolOk, type ToolResult } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

/*
 * Kari is the partner of one office and Ola its bookkeeper. Ola also has the
 * personal office created when he signed up. Per is in another office.
 */
let kari: string;
let ola: string;
let olaPersonal: string;
let per: string;
let office: string;

beforeAll(async () => {
  kari = await connectAs("Kari Partner", "kari@example.com");
  olaPersonal = await connectAs("Ola Bokholder", "ola@example.com");
  per = await connectAs("Per Annen", "per@example.com");
  office = claimsOf(kari)[ORG_CLAIM] as string;
  // auth.test.ts covers joining through an invite link; here the row is enough.
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind("ola-in-office", office, claimsOf(olaPersonal).sub, new Date(Date.now() + 1000).toISOString())
    .run();
  ola = await signedLike(olaPersonal, { [ORG_CLAIM]: office });

  // Record every answer while Kari's office is the only one of the two with sales.
  await loadTinyCompany(office);
  for (const [tool, args] of EVERY_CALL) alone.set(callName(tool, args), await callToolOk(tool, args, kari));

  // Then Per's office gets the same sales, except that its names are all marked.
  await loadTinyCompany(officeOf(per));
  await asOwner(async (client) => {
    for (const sql of [
      "UPDATE customers SET name = 'SECRET ' || name, city = 'SECRET ' || city WHERE org_id = $1",
      "UPDATE products SET name = 'SECRET ' || name WHERE org_id = $1",
      "UPDATE categories SET name = 'SECRET ' || name WHERE org_id = $1",
      "UPDATE orders SET order_number = 'SECRET ' || order_number WHERE org_id = $1",
      `UPDATE staging.flat_sales SET customer_name = 'SECRET ' || customer_name, customer_city = 'SECRET ' || customer_city,
        product_name = 'SECRET ' || product_name WHERE org_id = $1`,
    ]) {
      await client.query(sql, [officeOf(per)]);
    }
  });
});

/** Kari's answers from before Per's office had any sales. */
const alone = new Map<string, ToolResult>();
const callName = (tool: string, args: Record<string, unknown>) => `${tool} ${JSON.stringify(args)}`;

/** Every sales tool, with every question it knows. */
const EVERY_CALL: [tool: string, args: Record<string, unknown>][] = [
  ["describe_schema", {}],
  ["list_orders", {}],
  ["list_orders", { customer: "a", product: "books", from: "2026-01-01" }],
  ...SUMMARY_GROUPS.map((group_by): [string, Record<string, unknown>] => ["get_sales_summary", { group_by, limit: 50 }]),
  ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
  ...COMPARABLE_QUESTIONS.map((question): [string, Record<string, unknown>] => ["compare_designs", { question }]),
];

describe("sales belong to one office", () => {
  it.each(EVERY_CALL)("%s %o shows only the caller's own office", async (tool, args) => {
    const own = await callToolOk(tool, args, kari);
    const other = await callToolOk(tool, args, per);
    const none = await callToolOk(tool, args, olaPersonal);

    expect(own.isError).toBeFalsy();
    expect(JSON.stringify(own)).not.toContain("SECRET");
    // Another office's sales must not change anything, not even a count or a total.
    expect(own).toEqual(alone.get(callName(tool, args)));
    // The same sales give the same answer in the other office.
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll("SECRET ", ""));
    expect(plain(other.structuredContent)).toEqual(own.structuredContent);

    // An office without sales gets nothing, not somebody else's.
    for (const name of ["SECRET", "Alfa", "Beta", "Gamma", "T-1", "2120"]) expect(JSON.stringify(none)).not.toContain(name);
    if (tool === "describe_schema") {
      expect((none.structuredContent?.tables as { rows: number }[]).every((t) => t.rows === 0)).toBe(true);
    } else {
      expect(none.content[0]?.text).toMatch(/^This company has no/);
      const { rows, orders, differences } = none.structuredContent ?? {};
      expect(rows ?? orders ?? differences).toEqual([]);
    }
  });

  it("gives a bookkeeper the same sales as the partner of the office", async () => {
    const args = { group_by: "customer" };
    expect(await callToolOk("get_sales_summary", args, ola)).toEqual(await callToolOk("get_sales_summary", args, kari));
  });

  it("ignores a company ID slipped into the arguments", async () => {
    for (const [tool, args] of EVERY_CALL) {
      const result = await callToolOk(tool, { ...args, org_id: officeOf(per), orgId: officeOf(per) }, kari);
      expect(JSON.stringify(result), tool).not.toContain("SECRET");
    }
  });
});

describe("list_company_members", () => {
  it("shows a partner the staff of their own office only, a page at a time", async () => {
    const all = await callToolOk("list_company_members", {}, kari);
    expect(all.structuredContent).toEqual({
      members: [
        { name: "Kari Partner", email: "kari@example.com", role: "partner" },
        { name: "Ola Bokholder", email: "ola@example.com", role: "bookkeeper" },
      ],
      nextOffset: null,
    });

    const first = await callToolOk("list_company_members", { limit: 1 }, kari);
    expect(first.structuredContent).toMatchObject({ members: [{ name: "Kari Partner" }], nextOffset: 1 });
    const second = await callToolOk("list_company_members", { limit: 1, offset: 1 }, kari);
    expect(second.structuredContent).toMatchObject({ members: [{ name: "Ola Bokholder" }], nextOffset: null });
  });

  it("answers a bookkeeper with a 403 error and no names", async () => {
    const result = await callToolOk("list_company_members", {}, ola);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^403 Forbidden: only partners/);
    expect(JSON.stringify(result)).not.toContain("@example.com");
  });

  it("stops working as soon as a partner is demoted", async () => {
    const setRole = (role: string) =>
      env.DB.prepare("update member set role = ? where organizationId = ? and userId = ?")
        .bind(role, office, claimsOf(kari).sub)
        .run();
    await setRole("member");
    expect((await callToolOk("list_company_members", {}, kari)).isError).toBe(true);
    await setRole("admin");
    expect((await callToolOk("list_company_members", {}, kari)).isError).toBeFalsy();
  });
});
