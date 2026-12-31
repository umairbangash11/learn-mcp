import { expect, it } from "vitest";
import { readDatabase } from "../../src/db/client";
import { readOrders } from "../../src/sales/orders";
import { SUMMARIES, SUMMARY_GROUPS, TOTAL } from "../../src/sales/summaries";

// Part of `npm run db:check`: the tools' own queries, on real Neon data, as the
// connector role. The demo company's totals were worked out in step 5.
const DEMO = "demo-mn-regnskap";

it("pages through all 87 demo orders, each once", async () => {
  const filters = { from: null, to: null, customer: null, product: null };
  const { seen, total } = await readDatabase(async (query) => {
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
  const { orders } = await readDatabase((query) => readOrders(query, DEMO, filters, null, 50));
  expect(orders.length).toBeGreaterThan(0);
  expect(orders.every((o) => o.customer === "Elgtråkk Sport AS")).toBe(true);
});

it("adds up to the same total however it is grouped", async () => {
  await readDatabase(async (query) => {
    expect(await query(TOTAL, [DEMO, null, null])).toEqual([{ orders: 87, revenue: 1_305_395 }]);
    for (const group of SUMMARY_GROUPS) {
      const rows = await query<{ revenue: number }>(SUMMARIES[group].sql, [DEMO, null, null, 50]);
      expect(rows.reduce((sum, r) => sum + r.revenue, 0), group).toBe(1_305_395);
    }
  });
});
