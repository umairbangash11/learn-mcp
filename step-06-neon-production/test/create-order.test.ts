import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { forTenant } from "../src/db/client";
import { callToolOk, rpc } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

/** A new office for each test, with the four orders T-1 to T-4 from test/sales.ts. */
let token: string;
let people = 0;
const newOffice = async () => {
  people += 1;
  const created = await connectAs(`Partner ${people}`, `partner${people}@example.com`);
  await loadTinyCompany(officeOf(created));
  return created;
};
beforeEach(async () => {
  token = await newOffice();
}, 30_000);
afterEach(() => vi.restoreAllMocks());

const order = (changes: Record<string, unknown> = {}) => ({
  request_id: crypto.randomUUID(),
  customer: "Alfa AS",
  order_date: "2026-07-01",
  lines: [{ product: "Books", quantity: 3 }, { product: "VAT", quantity: 1 }],
  ...changes,
});
const create = (args: Record<string, unknown>, as = token) => callToolOk("create_order", args, as);

/** Runs SQL as the owner, with the office as $1. */
const sql = async <Row extends object>(text: string, as = token): Promise<Row[]> =>
  asOwner(async (client) => (await client.query<Row>(text, [officeOf(as)])).rows);
const counts = async (as = token) =>
  (await sql<{ orders: number; lines: number }>(
    `SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
       (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS lines`, as))[0];
const UNCHANGED = { orders: 4, lines: 5 };

describe("create_order", () => {
  it("records the order with its lines at today's prices", async () => {
    const result = await create(order());
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      order_number: "T-5",
      order_date: "2026-07-01",
      customer: "Alfa AS",
      lines: [
        { product: "Books", quantity: 3, unit_price: 120, line_total: 360 },
        { product: "VAT", quantity: 1, unit_price: 500, line_total: 500 },
      ],
      total: 860,
      alreadyRecorded: false,
    });
    expect(await counts()).toEqual({ orders: 5, lines: 7 });
    const listed = await callToolOk("list_orders", { limit: 1 }, token);
    expect(listed.structuredContent?.orders).toMatchObject([{ order_number: "T-5", total: 860, lines: 2 }]);
  });

  it("keeps the price of the day when the price changes later", async () => {
    await create(order());
    await sql("UPDATE products SET price = price * 2 WHERE org_id = $1");
    const listed = await callToolOk("list_orders", { limit: 1 }, token);
    expect(listed.structuredContent?.orders).toMatchObject([{ order_number: "T-5", total: 860 }]);
    expect((await create(order())).structuredContent).toMatchObject({ order_number: "T-6", total: 1720 });
  });

  it("finds the client by name or email address, whatever the capitals", async () => {
    for (const customer of ["alfa as", " ALFA AS ", "Alfa@Example.com"]) {
      expect((await create(order({ customer }))).structuredContent, customer).toMatchObject({ customer: "Alfa AS" });
    }
  });

  it("can be used by a bookkeeper too", async () => {
    const own = await connectAs("Ola Bokholder", `ola${people}@example.com`);
    await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
      .bind(`ola-${people}`, officeOf(token), claimsOf(own).sub, new Date().toISOString())
      .run();
    const bookkeeper = await signedLike(own, { [ORG_CLAIM]: officeOf(token) });
    expect((await create(order(), bookkeeper)).structuredContent).toMatchObject({ order_number: "T-5" });
  });

  it("is marked as a tool that writes, but that a retry can't harm", async () => {
    const { result } = await rpc<{ tools: { name: string; annotations: unknown }[] }>("tools/list", {}, token);
    expect(result?.tools.find((t) => t.name === "create_order")?.annotations).toEqual({
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
  });
});

describe("order numbers", () => {
  it("start at ORD-1001 in a company without orders", async () => {
    await sql("DELETE FROM order_items WHERE org_id = $1");
    await sql("DELETE FROM orders WHERE org_id = $1");
    expect((await create(order())).structuredContent).toMatchObject({ order_number: "ORD-1001" });
    expect((await create(order())).structuredContent).toMatchObject({ order_number: "ORD-1002" });
  });

  it("follow the highest number of the newest series, and keep its zeros", async () => {
    await sql("INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES ($1, 5, '2026/0099', 1, '2020-01-01'), ($1, 6, 'no number', 1, '2020-01-01')");
    expect((await create(order())).structuredContent).toMatchObject({ order_number: "2026/0100" });
  });

  it("are all different when ten orders arrive together", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => create(order())));
    expect(results.map((r) => Number(String(r.structuredContent?.order_number).slice(2))).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 5),
    );
  });
});

describe("a retry", () => {
  it("returns the first order instead of adding a second", async () => {
    const args = order();
    const first = await create(args);
    // The model may change capitals or the order of the lines when it tries again.
    const again = await create({ ...args, customer: "ALFA AS", lines: [...args.lines].reverse() });
    expect(again.structuredContent).toEqual({ ...first.structuredContent, alreadyRecorded: true });
    expect(again.content[0]?.text).toContain("nothing was added");
    expect(await counts()).toEqual({ orders: 5, lines: 7 });
  });

  it("adds one order when five copies of the request arrive together", async () => {
    const args = order();
    const results = await Promise.all(Array.from({ length: 5 }, () => create(args)));
    expect(new Set(results.map((r) => r.structuredContent?.order_number))).toEqual(new Set(["T-5"]));
    expect(results.filter((r) => r.structuredContent?.alreadyRecorded === false)).toHaveLength(1);
    expect(await counts()).toEqual({ orders: 5, lines: 7 });
  });

  it("is refused when the request_id belongs to a different order", async () => {
    const args = order();
    await create(args);
    for (const change of [{ customer: "Beta AS" }, { order_date: "2026-07-02" }, { lines: [{ product: "Books", quantity: 4 }] }]) {
      const result = await create({ ...args, ...change });
      expect(result.isError, JSON.stringify(change)).toBe(true);
      expect(result.content[0]?.text).toContain("Make a new request_id");
    }
    expect(await counts()).toEqual({ orders: 5, lines: 7 });
  });
});

describe("all or nothing", () => {
  it("leaves no order behind when a line can't be saved", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Makes Postgres itself refuse the second insert, after the order's own row went in.
    await asOwner((client) =>
      client.query(`CREATE OR REPLACE FUNCTION fail_on_666() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF NEW.quantity = 666 THEN RAISE EXCEPTION 'Alfa AS failed on purpose'; END IF; RETURN NEW; END $$;
        CREATE OR REPLACE TRIGGER fail_on_666 BEFORE INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION fail_on_666()`),
    );
    const args = order({ lines: [{ product: "Books", quantity: 1 }, { product: "VAT", quantity: 666 }] });
    const result = await create(args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("with the same request_id");
    expect(await counts()).toEqual(UNCHANGED);
    // Neither the model nor the log sees what Postgres said, which can hold a row's values.
    const logged = JSON.stringify(log.mock.calls.map((call) => call.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : x))));
    expect(JSON.stringify(result) + logged).not.toContain("failed on purpose");
    // The same request works once the problem is gone.
    await asOwner((client) => client.query("DROP TRIGGER fail_on_666 ON order_items"));
    expect((await create(args)).structuredContent).toMatchObject({ order_number: "T-5", alreadyRecorded: false });
  });

  it("never reports success when a failed query was ignored", async () => {
    const run = forTenant({ orgId: "nobody" }, async (query) => {
      await query("SELECT 1 / 0").catch(() => {});
      return "saved";
    }, { write: true });
    await expect(run).rejects.toThrow("rolled back, so nothing was saved");
  });

  it("asks for a safe retry when Neon is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = env.HYPERDRIVE;
    const broken = new URL(real.connectionString);
    broken.port = "1";
    env.HYPERDRIVE = { connectionString: broken.href } as Hyperdrive;
    try {
      const result = await create(order());
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("again in a moment with the same request_id");
    } finally {
      env.HYPERDRIVE = real;
    }
  });
});

describe("what it refuses", () => {
  const line = { product: "Books", quantity: 1 };

  it("explains each mistake, and saves nothing", async () => {
    const mistakes: [change: Record<string, unknown>, message: string][] = [
      [{ request_id: "1" }, "must be a UUID"],
      [{ request_id: undefined }, "must be a UUID"],
      [{ customer: " " }, "can't be empty"],
      [{ order_date: "2026-02-30" }, "real date"],
      [{ order_date: "2999-01-01" }, "in the future"],
      [{ order_date: "0026-07-01" }, "before the year 2000"],
      [{ lines: [] }, "at least one line"],
      [{ lines: Array.from({ length: 51 }, () => line) }, "at most 50 lines"],
      [{ lines: [{ ...line, quantity: 0 }] }, "at least 1"],
      [{ lines: [{ ...line, quantity: 1.5 }] }, "whole number"],
      [{ lines: [{ ...line, quantity: 10_001 }] }, "at most 10000"],
      [{ lines: [{ ...line, unit_price: 1 }] }, "unit_price"],
      [{ org_id: "another-office" }, "org_id"],
      [{ customer: "Alfa" }, "Did the user mean one of these: Alfa AS?"],
      [{ customer: "Nobody" }, "can't add new clients"],
      [{ customer: "'; DROP TABLE orders; --" }, "Nothing was recorded"],
      [{ lines: [line, { product: "Bookz", quantity: 1 }] }, 'No service is called "Bookz". Nothing was recorded. The services are: Books, Never sold, VAT.'],
      [{ lines: [line, { product: "BOOKS", quantity: 2 }] }, "Add up their quantities"],
    ];
    for (const [change, message] of mistakes) {
      const result = await create(order(change));
      expect(result.isError, JSON.stringify(change)).toBe(true);
      expect(result.content[0]?.text, JSON.stringify(change)).toContain(message);
    }
    expect(await counts()).toEqual(UNCHANGED);
  });

  it("asks which client when two have the same name", async () => {
    await sql("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 9, 'Alfa AS', 'other-alfa@example.com', 'Bodø')");
    const result = await create(order());
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("alfa@example.com, other-alfa@example.com");
    expect((await create(order({ customer: "other-alfa@example.com" }))).isError).toBeFalsy();
  });
});

describe("another office", () => {
  it("can't be reached, and gives the same answer as something that doesn't exist", async () => {
    const other = await newOffice();
    await sql("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 9, 'Hemmelig AS', 'secret@example.com', 'Oslo')", other);
    await sql("INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 9, 1, 'Hidden', 1)", other);
    const text = async (change: Record<string, unknown>) => (await create(order(change))).content[0]?.text;

    expect(await text({ customer: "Hemmelig AS" })).toBe((await text({ customer: "Missing AS" }))?.replace("Missing", "Hemmelig"));
    expect(await text({ customer: "secret@example.com" })).toBe((await text({ customer: "nobody@example.com" }))?.replace("nobody", "secret"));
    expect(await text({ lines: [{ product: "Hidden", quantity: 1 }] })).toBe(
      (await text({ lines: [{ product: "Absent", quantity: 1 }] }))?.replace("Absent", "Hidden"),
    );
    expect(await counts()).toEqual(UNCHANGED);
    expect(await counts(other)).toEqual(UNCHANGED);
  });

  it("can use the same request_id without either noticing", async () => {
    const other = await newOffice();
    const args = order();
    for (const as of [token, other]) {
      expect((await create(args, as)).structuredContent).toMatchObject({ order_number: "T-5", alreadyRecorded: false });
      expect(await counts(as)).toEqual({ orders: 5, lines: 7 });
    }
  });
});
