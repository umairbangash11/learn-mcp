import { beforeAll, describe, expect, it } from "vitest";
import { SUMMARY_GROUPS } from "../src/sales/summaries";
import { callToolOk } from "./mcp";
import { connectAs } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

/** Four orders to check by hand (see test/sales.ts), and an office with 60 for paging. */
let tiny: string;
let busy: string;

beforeAll(async () => {
  tiny = await connectAs("Tiny Partner", "tiny@example.com");
  busy = await connectAs("Busy Partner", "busy@example.com");
  await loadTinyCompany(officeOf(tiny));
  await asOwner(async (client) => {
    await client.query("BEGIN");
    // Three orders a day for 20 days, so pages keep ending between orders with the same date.
    for (const sql of [
      "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Ålesund 100% Fisk AS', 'fisk@example.com', 'Ålesund')",
      "INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Tax')",
      "INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, 'VAT', 10)",
      `INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date)
       SELECT $1, n, 'B-' || (1000 + n), 1, date '2026-03-01' + (n - 1) / 3 FROM generate_series(1, 60) AS n`,
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, n, 1, 1, 10 FROM generate_series(1, 60) AS n",
    ]) {
      await client.query(sql, [officeOf(busy)]);
    }
    await client.query("COMMIT");
  });
}, 30_000);

interface Page {
  orders: { order_number: string; order_date: string; customer: string; lines: number; total: number }[];
  nextCursor: string | null;
}
const list = async (args: Record<string, unknown>, token = tiny) => callToolOk("list_orders", args, token);
const page = async (args: Record<string, unknown>, token = tiny) => (await list(args, token)).structuredContent as unknown as Page;
const numbers = ({ orders }: Page) => orders.map((o) => o.order_number);

describe("list_orders", () => {
  it("lists orders newest first, with the client and the total", async () => {
    expect(await page({})).toEqual({
      orders: [
        { order_number: "T-4", order_date: "2026-06-25", customer: "Gamma AS", lines: 1, total: 1000 },
        { order_number: "T-3", order_date: "2026-06-20", customer: "Alfa AS", lines: 1, total: 120 },
        { order_number: "T-2", order_date: "2026-02-05", customer: "Beta AS", lines: 1, total: 300 },
        { order_number: "T-1", order_date: "2026-01-10", customer: "Alfa AS", lines: 2, total: 700 },
      ],
      nextCursor: null,
    });
  });

  it("filters by period, client and service, alone and together", async () => {
    expect(numbers(await page({ from: "2026-02-05", to: "2026-06-20" }))).toEqual(["T-3", "T-2"]);
    expect(numbers(await page({ customer: "alfa" }))).toEqual(["T-3", "T-1"]);
    expect(numbers(await page({ product: "vat" }))).toEqual(["T-4", "T-1"]);
    expect(numbers(await page({ customer: " ALFA ", product: "VAT", to: "2026-03-31" }))).toEqual(["T-1"]);
    // The total is the whole order's, not only the service searched for.
    expect((await page({ customer: "alfa", product: "vat" })).orders[0]?.total).toBe(700);
  });

  it("treats a filter as plain text, Norwegian letters included", async () => {
    expect((await page({ customer: "ålesund 100% FISK", limit: 50 }, busy)).orders).toHaveLength(50);
    for (const customer of ["%", "_", "' OR '1'='1", "x'; DROP TABLE orders; --"]) {
      expect((await page({ customer })).orders, customer).toEqual([]);
    }
    expect((await page({})).orders).toHaveLength(4);
  });

  it.each([1, 7, 20, 50])("reaches every order exactly once, %i at a time", async (limit) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const result: Page = await page({ limit, ...(cursor ? { cursor } : {}) }, busy);
      expect(result.orders.length).toBeLessThanOrEqual(limit);
      seen.push(...numbers(result));
      cursor = result.nextCursor;
    } while (cursor && seen.length < 100);
    expect(seen).toEqual(Array.from({ length: 60 }, (_, i) => `B-${1060 - i}`));
  });

  it("doesn't repeat or skip an order when one is added between two pages", async () => {
    const first = await page({ limit: 2 });
    expect(numbers(first)).toEqual(["T-4", "T-3"]);
    const add = "INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 99, 'T-99', 1, '2026-06-30')";
    await asOwner((client) => client.query(add, [officeOf(tiny)]));
    try {
      expect(numbers(await page({ limit: 2, cursor: first.nextCursor }))).toEqual(["T-2", "T-1"]);
    } finally {
      await asOwner((client) => client.query("DELETE FROM orders WHERE org_id = $1 AND order_id = 99", [officeOf(tiny)]));
    }
  });

  it("explains a cursor it can't use", async () => {
    const { nextCursor } = await page({ limit: 1 });
    const changed = await list({ limit: 1, cursor: nextCursor, customer: "alfa" });
    expect(changed.isError).toBe(true);
    expect(changed.content[0]?.text).toContain("Repeat the same filters");
    const pack = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const cursor of ["", "2", "not a cursor", pack({}), pack(["2026-02-30", "T-1", "[]"]), pack(["' OR 1=1 --", "x", "y"])]) {
      const result = await list({ cursor });
      expect(result.isError, cursor).toBe(true);
      expect(result.content[0]?.text, cursor).toContain("leave cursor out");
    }
  });

  it("shows only the caller's own orders when the cursor came from another office", async () => {
    const { nextCursor } = await page({ limit: 1 }, busy);
    const result = await page({ limit: 50, cursor: nextCursor });
    // Busy's first page ended in March 2026, and these are Tiny's own orders before that.
    expect(numbers(result)).toEqual(["T-2", "T-1"]);
  });

  it("keeps a full page small enough for a model", async () => {
    expect(JSON.stringify(await list({}, busy)).length).toBeLessThan(6_000);
    expect(JSON.stringify(await list({ limit: 50 }, busy)).length).toBeLessThan(15_000);
  });

  it("says which dates have orders when nothing is found", async () => {
    const result = await list({ from: "2030-01-01" });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain("run from 2026-01-10 to 2026-06-25");
  });

  it("refuses wrong input with a message that helps", async () => {
    for (const [args, message] of [
      [{ limit: 51 }, "nextCursor"],
      [{ limit: 0 }, "at least 1"],
      [{ from: "2026-02-30" }, "YYYY-MM-DD"],
      [{ from: "2026-06-01", to: "2026-01-01" }, "Swap the two dates"],
      [{ customer: "  " }, "Leave it out"],
    ] as const) {
      const result = await list(args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.content[0]?.text).toContain(message);
    }
  });
});

describe("get_sales_summary", () => {
  const summary = async (args: Record<string, unknown>, token = tiny) => callToolOk("get_sales_summary", args, token);

  // Worked out by hand from the four orders in test/sales.ts.
  it.each([
    ["month", [
      { month: "2026-06", orders: 2, revenue: 1120 },
      { month: "2026-02", orders: 1, revenue: 300 },
      { month: "2026-01", orders: 1, revenue: 700 },
    ]],
    ["product", [
      { product: "VAT", category: "Tax", quantity: 3, revenue: 1500 },
      { product: "Books", category: "Bookkeeping", quantity: 6, revenue: 620 },
    ]],
    ["customer", [
      { customer: "Gamma AS", city: "Oslo", orders: 1, revenue: 1000 },
      { customer: "Alfa AS", city: "Oslo", orders: 2, revenue: 820 },
      { customer: "Beta AS", city: "Bergen", orders: 1, revenue: 300 },
    ]],
  ])("adds up by %s", async (group_by, rows) => {
    expect((await summary({ group_by })).structuredContent).toEqual({
      group_by,
      rows,
      moreRows: false,
      total: { orders: 4, revenue: 2120 },
      dataFrom: "2026-01-10",
      dataTo: "2026-06-25",
    });
  });

  it("covers both ends of the period, in the rows and in the total", async () => {
    expect((await summary({ group_by: "month", from: "2026-02-05", to: "2026-06-20" })).structuredContent).toMatchObject({
      rows: [{ month: "2026-06", revenue: 120 }, { month: "2026-02", revenue: 300 }],
      total: { orders: 2, revenue: 420 },
    });
  });

  it("keeps the total complete when the limit leaves rows out", async () => {
    for (const group_by of SUMMARY_GROUPS) {
      const result = await summary({ group_by, limit: 1 });
      expect(result.structuredContent?.rows, group_by).toHaveLength(1);
      expect(result.structuredContent, group_by).toMatchObject({ moreRows: true, total: { orders: 4, revenue: 2120 } });
    }
  });

  it("agrees with adding up every order one by one", async () => {
    const { orders } = await page({ limit: 50 });
    const { total } = (await summary({ group_by: "product" })).structuredContent as { total: unknown };
    expect(total).toEqual({ orders: orders.length, revenue: orders.reduce((sum, o) => sum + o.total, 0) });
  });

  it("gives an empty answer for a period without orders, and refuses wrong input", async () => {
    const empty = await summary({ group_by: "month", from: "2030-01-01" });
    expect(empty.isError).toBeFalsy();
    expect(empty.structuredContent).toMatchObject({ rows: [], total: { orders: 0, revenue: 0 } });
    expect(empty.content[0]?.text).toContain("run from 2026-01-10 to 2026-06-25");
    for (const args of [{}, { group_by: "city" }, { group_by: "month; DROP TABLE orders" }, { group_by: "month", limit: 51 }]) {
      expect((await summary(args)).isError, JSON.stringify(args)).toBe(true);
    }
  });
});
