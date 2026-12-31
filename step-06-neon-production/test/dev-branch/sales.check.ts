import { expect, it } from "vitest";
import { forTenant } from "../../src/db/client";
import { recordOrder } from "../../src/sales/new-order";
import { readOrders } from "../../src/sales/orders";
import { SUMMARIES, SUMMARY_GROUPS, TOTAL } from "../../src/sales/summaries";

// Part of `npm run db:check`: the tools' own queries, on real Neon data, as the
// connector role. The demo company's totals were worked out in step 5.
const DEMO = "demo-mn-regnskap";
const demo = { orgId: DEMO };

it("pages through all 87 demo orders, each once", async () => {
  const filters = { from: null, to: null, customer: null, product: null };
  const { seen, total } = await forTenant(demo, async (query) => {
    const seen: string[] = [];
    let total = 0;
    let after = null;
    do {
      const page = await readOrders(query, DEMO, filters, after, 20);
      seen.push(...page.orders.map((o) => o.order_number));
      total += page.orders.reduce((sum, o) => sum + o.total, 0);
      after = page.next;
    } while (after && seen.length < 200);
    return { seen, total };
  });
  expect(new Set(seen).size).toBe(87);
  expect(seen).toHaveLength(87);
  expect(total).toBe(1_305_395);
});

it("finds a client with Norwegian letters, whatever the capitals", async () => {
  const filters = { from: null, to: null, customer: "ELGTRÅKK", product: null };
  const { orders } = await forTenant(demo, (query) => readOrders(query, DEMO, filters, null, 50));
  expect(orders.length).toBeGreaterThan(0);
  expect(orders.every((o) => o.customer === "Elgtråkk Sport AS")).toBe(true);
});

it("adds up to the same total however it is grouped", async () => {
  await forTenant(demo, async (query) => {
    expect(await query(TOTAL, [DEMO, null, null])).toEqual([{ orders: 87, revenue: 1_305_395 }]);
    for (const group of SUMMARY_GROUPS) {
      const rows = await query<{ revenue: number }>(SUMMARIES[group].sql, [DEMO, null, null, 50]);
      expect(rows.reduce((sum, r) => sum + r.revenue, 0), group).toBe(1_305_395);
    }
  });
});

it("can record an order as the connector role, and undoes it again", async () => {
  const requestId = crypto.randomUUID();
  const undo = new Error("undone on purpose");
  let outcome;
  await expect(
    forTenant(demo, async (query) => {
      const [customer] = await query<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [DEMO]);
      const products = await query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 LIMIT 2", [DEMO]);
      outcome = await recordOrder(query, DEMO, {
        requestId, customer: customer?.email ?? "", date: "2026-12-31", lines: products.map((p) => ({ product: p.name, quantity: 1 })),
      });
      throw undo;
    }, { write: true }),
  ).rejects.toBe(undo);
  expect(outcome).toMatchObject({ order: { order_number: expect.stringMatching(/^MN-\d+$/) }, alreadyRecorded: false });
  expect(await forTenant(demo, (query) => query("SELECT 1 FROM orders WHERE request_id = $1", [requestId]))).toEqual([]);
});

it("sees no other company's rows, even when a query has no org_id filter", async () => {
  const everything = "SELECT DISTINCT org_id FROM orders";
  expect(await forTenant(demo, (query) => query(everything))).toEqual([{ org_id: DEMO }]);
  expect(await forTenant({ orgId: "nobody" }, (query) => query(everything))).toEqual([]);
});
