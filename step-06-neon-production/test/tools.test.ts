import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions";
import { callToolOk, rpc } from "./mcp";
import { connectAs } from "./oauth";
import { loadTinyCompany, officeOf } from "./sales";

let token: string;
beforeAll(async () => {
  token = await connectAs("Tiny Partner", "tiny@example.com");
  await loadTinyCompany(officeOf(token));
});
afterEach(() => vi.restoreAllMocks());

const ask = async (args: Record<string, unknown>) => callToolOk("answer_business_question", args, token);

describe("the tool list", () => {
  it("has only read-only tools, and none takes a company, a user or SQL", async () => {
    interface Tool {
      name: string;
      annotations: Record<string, boolean>;
      inputSchema: { properties?: Record<string, unknown> };
    }
    const { result } = await rpc<{ tools: Tool[] }>("tools/list", {}, token);
    const inputs = Object.fromEntries((result?.tools ?? []).map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {})]));
    expect(inputs).toEqual({
      describe_schema: [],
      answer_business_question: ["question", "from", "to", "limit"],
      compare_designs: ["question"],
      list_company_members: ["limit", "offset"],
    });
    for (const tool of result?.tools ?? []) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
  });
});

describe("answer_business_question", () => {
  // Worked out by hand from the four orders in test/sales.ts.
  const answers: Record<(typeof QUESTION_NAMES)[number], unknown[]> = {
    monthly_revenue: [
      { month: "2026-01", orders: 1, revenue: 700 },
      { month: "2026-02", orders: 1, revenue: 300 },
      { month: "2026-06", orders: 2, revenue: 1120 },
    ],
    top_products: [
      { product: "VAT", category: "Tax", quantity: 3, revenue: 1500 },
      { product: "Books", category: "Bookkeeping", quantity: 6, revenue: 620 },
    ],
    best_customers: [
      { customer: "Gamma AS", city: "Oslo", orders: 1, revenue: 1000 },
      { customer: "Alfa AS", city: "Oslo", orders: 2, revenue: 820 },
      { customer: "Beta AS", city: "Bergen", orders: 1, revenue: 300 },
    ],
    revenue_by_category: [
      { category: "Tax", revenue: 1500, percent_of_total: 70.8 },
      { category: "Bookkeeping", revenue: 620, percent_of_total: 29.2 },
    ],
    average_order_value: [{ orders: 4, average: 530, smallest: 120, largest: 1000 }],
    customers_by_city: [
      { city: "Oslo", customers: 2, revenue: 1820 },
      { city: "Bergen", customers: 1, revenue: 300 },
    ],
    new_customers_by_month: [
      { month: "2026-01", new_customers: 1 },
      { month: "2026-02", new_customers: 1 },
      { month: "2026-06", new_customers: 1 },
    ],
    inactive_customers: [{ customer: "Beta AS", city: "Bergen", last_order: "2026-02-05", days_since: 140 }],
    price_changes: [
      { product: "Books", unit_price: 100, first_sold: "2026-01-10", last_sold: "2026-02-05" },
      { product: "Books", unit_price: 120, first_sold: "2026-06-20", last_sold: "2026-06-20" },
    ],
    latest_orders: [
      { order_number: "T-4", order_date: "2026-06-25", customer: "Gamma AS", lines: 1, total: 1000 },
      { order_number: "T-3", order_date: "2026-06-20", customer: "Alfa AS", lines: 1, total: 120 },
      { order_number: "T-2", order_date: "2026-02-05", customer: "Beta AS", lines: 1, total: 300 },
      { order_number: "T-1", order_date: "2026-01-10", customer: "Alfa AS", lines: 2, total: 700 },
    ],
  };

  it.each(QUESTION_NAMES)("answers %s", async (question) => {
    expect((await ask({ question })).structuredContent).toEqual({
      question,
      rows: answers[question],
      moreRows: false,
      dataFrom: "2026-01-10",
      dataTo: "2026-06-25",
    });
  });

  it("includes both ends of the period", async () => {
    const rows = async (from: string, to: string) =>
      (await ask({ question: "latest_orders", from, to })).structuredContent?.rows as { order_number: string }[];
    expect((await rows("2026-02-05", "2026-06-20")).map((r) => r.order_number)).toEqual(["T-3", "T-2"]);
    // Alfa's first order was in January, so in June only Gamma is new.
    expect((await ask({ question: "new_customers_by_month", from: "2026-06-01" })).structuredContent?.rows).toEqual([
      { month: "2026-06", new_customers: 1 },
    ]);
  });

  it("says when there are more rows, and when there are none", async () => {
    expect((await ask({ question: "latest_orders", limit: 1 })).structuredContent).toMatchObject({
      rows: [{ order_number: "T-4" }],
      moreRows: true,
    });
    for (const question of QUESTION_NAMES) {
      const empty = await ask({ question, from: "2030-01-01", to: "2030-12-31" });
      expect(empty.isError, question).toBeFalsy();
      expect(empty.structuredContent?.rows, question).toEqual([]);
      expect(empty.content[0]?.text, question).toContain("run from 2026-01-10 to 2026-06-25");
    }
  });

  it("refuses SQL, unknown questions, impossible dates and limits", async () => {
    const wrong: Record<string, unknown>[] = [
      { question: "SELECT * FROM customers" },
      { question: "monthly_revenue; DROP TABLE orders" },
      { question: "monthly_revenue", from: "2026-02-30" },
      { question: "monthly_revenue", from: "2026-01-01' OR '1'='1" },
      { question: "monthly_revenue", from: "2026-06-01", to: "2026-01-01" },
      { question: "monthly_revenue", limit: 51 },
    ];
    for (const args of wrong) expect((await ask(args)).isError, JSON.stringify(args)).toBe(true);
    expect((await ask({ question: "average_order_value" })).structuredContent).toMatchObject({ rows: [{ orders: 4 }] });
  });
});

describe("compare_designs", () => {
  const compare = async (question: string) => (await callToolOk("compare_designs", { question }, token)).structuredContent;

  it("shows the client with two cities", async () => {
    expect(await compare("customers_by_city")).toMatchObject({
      sameRows: 1, // Bergen
      differences: [
        { key: "Oslo", spreadsheet: { customers: 2, revenue: 1120 }, tables: { customers: 2, revenue: 1820 } },
        { key: "Moss", spreadsheet: { customers: 1, revenue: 0 }, tables: null },
      ],
    });
  });

  it("shows the money lost in a cell with a list", async () => {
    const result = await compare("monthly_revenue");
    expect(result).toMatchObject({
      sameRows: 2,
      differences: [{ key: "2026-01", spreadsheet: { orders: 1, revenue: 0 }, tables: { orders: 1, revenue: 700 } }],
    });
    const findings = (result?.anomalies as { kind: string; finding: string }[]).map((a) => `${a.kind}: ${a.finding}`);
    expect(findings[0]).toContain("1 of 4 rows");
    expect(findings[0]).toContain("misses 700 NOK");
    expect(findings[1]).toContain("Alfa AS (Moss and Oslo)");
    expect(findings[3]).toContain("2 client(s) have only one order");
  });

  it("shows the list as a service of its own", async () => {
    const result = await compare("top_products");
    expect((result?.differences as { key: string }[]).map((d) => d.key).sort()).toEqual(["Books", "Books; VAT", "VAT"]);
  });
});

describe("describe_schema", () => {
  it("describes the real tables, and shows no one's data", async () => {
    const result = await callToolOk("describe_schema", {}, token);
    const tables = result.structuredContent?.tables as { name: string; rows: number; columns: { name: string }[]; rules: string[] }[];
    expect(tables.map((t) => [t.name, t.rows])).toEqual([
      ["customers", 3], ["categories", 2], ["products", 3], ["orders", 4], ["order_items", 5], ["staging.flat_sales", 4],
    ]);
    const orders = tables.find((t) => t.name === "orders");
    expect(orders?.columns.map((c) => c.name)).toEqual(["org_id", "order_id", "order_number", "customer_id", "order_date"]);
    expect(orders?.rules).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)");
    const all = JSON.stringify(result);
    for (const secret of ["Alfa", "example.com", "schema_migrations", officeOf(token)]) expect(all).not.toContain(secret);
    // It has to fit comfortably in a model's context.
    expect(all.length).toBeLessThan(15_000);
  });
});

describe("when Neon is down", () => {
  it("gives a clear tool error, with no connection details in the reply or the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = env.HYPERDRIVE;
    const broken = new URL(real.connectionString);
    broken.port = "1";
    env.HYPERDRIVE = { connectionString: broken.href } as Hyperdrive;
    try {
      for (const [name, args] of [
        ["describe_schema", {}],
        ["answer_business_question", { question: "monthly_revenue" }],
        ["compare_designs", { question: "monthly_revenue" }],
      ] as const) {
        const result = await callToolOk(name, args, token);
        expect(result.isError, name).toBe(true);
        expect(result.content[0]?.text, name).toMatch(/the sales database didn't respond\. Try again in a moment\.$/);
      }
    } finally {
      env.HYPERDRIVE = real;
    }
    expect(log).toHaveBeenCalledTimes(3);
    const logged = JSON.stringify(log.mock.calls.map((call) => call.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : x))));
    expect(logged).toContain("Database connection failed");
    for (const secret of [broken.password, broken.hostname]) expect(logged).not.toContain(secret);
  });
});
