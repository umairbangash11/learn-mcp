import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { forTenant } from "../src/db/client";
import { QUESTION_NAMES } from "../src/sales/questions";
import { COMPARABLE_QUESTIONS } from "../src/sales/spreadsheet";
import { SUMMARY_GROUPS } from "../src/sales/summaries";
import { callToolOk, type ToolResult } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

/**
 * Tries every sales tool as two offices. The same cases run twice, against two
 * different guards, because each hides a mistake in the other:
 * - isolation.test.ts signs in as the connector, so row-level security is on.
 * - query-check.test.ts signs in as a role that skips row-level security, so only
 *   the org_id filters in our own queries keep the offices apart.
 */
export function everyToolKeepsOfficesApart(signedInAs: string, connectionString?: string): void {
  /*
   * Kari is the partner of one office and Ola its bookkeeper. Ola also has the
   * personal office created when he signed up. Per is in another office.
   */
  let kari: string;
  let ola: string;
  let olaPersonal: string;
  let per: string;
  let office: string;

  const real = env.HYPERDRIVE;
  afterAll(() => {
    env.HYPERDRIVE = real;
  });

  beforeAll(async () => {
    if (connectionString) env.HYPERDRIVE = { connectionString } as Hyperdrive;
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
        "UPDATE products SET name = 'SECRET ' || name, price = price * 7 WHERE org_id = $1",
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

  describe(`sales belong to one office, signed in as ${signedInAs}`, () => {
    it("really is signed in that way", async () => {
      const [role] = await forTenant({ orgId: office }, (query) =>
        query<{ skips: boolean }>("SELECT rolbypassrls OR rolsuper AS skips FROM pg_roles WHERE rolname = current_user"),
      );
      expect(role?.skips).toBe(connectionString !== undefined);
    });

    it.each(EVERY_CALL)("%s %o shows only the caller's own office", async (tool, args) => {
      const own = await callToolOk(tool, args, kari);
      const other = await callToolOk(tool, args, per);
      const none = await callToolOk(tool, args, olaPersonal);

      expect(own.isError).toBeFalsy();
      // The caller's own sales must be there: a tool that shows nothing to anyone isn't safe, it is broken.
      expect(JSON.stringify(own.structuredContent)).toMatch(tool === "describe_schema" ? /"rows":[1-9]/ : /"(orders|rows)":\[\{|"tables":\{/);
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

    it("records an order without touching or noticing the other office", async () => {
      // The same client, services and request in both offices. Only the prices differ.
      const args = {
        request_id: crypto.randomUUID(), customer: "alfa@example.com", order_date: "2026-07-01",
        lines: [{ product: "Books", quantity: 2 }, { product: "VAT", quantity: 1 }],
      };
      const theirs = await callToolOk("create_order", { ...args, lines: args.lines.map((l) => ({ ...l, product: `SECRET ${l.product}` })) }, per);
      expect(theirs.structuredContent).toMatchObject({ order_number: "SECRET T-5", total: 7 * 740, alreadyRecorded: false });
      const own = await callToolOk("create_order", args, kari);
      expect(own.structuredContent).toMatchObject({ order_number: "T-5", total: 740, alreadyRecorded: false });
      expect((await callToolOk("create_order", args, kari)).structuredContent).toEqual({ ...own.structuredContent, alreadyRecorded: true });
      for (const change of [{ customer: "SECRET Alfa AS" }, { lines: [{ product: "SECRET Books", quantity: 1 }] }]) {
        const refused = await callToolOk("create_order", { ...args, ...change, request_id: crypto.randomUUID() }, kari);
        expect(refused.isError).toBe(true);
        // The answer repeats what was asked for, and names nothing else of the other office.
        expect(JSON.stringify(refused).split("SECRET")).toHaveLength(2);
      }
    });
  });
}
