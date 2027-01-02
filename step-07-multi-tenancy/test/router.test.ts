import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callToolOk, rpc } from "./mcp";
import { connectAs } from "./oauth";
import { Browser } from "./browser";
import { asOwner, loadTinyCompany, officeOf } from "./sales";

/*
 * Two companies on two real databases. Each also has decoy rows, under its own ID, in
 * the database that isn't its own. Row-level security can't hide those, because the
 * company is right. Only the router keeps them out, so one wrong turn shows WRONG.
 */
const ENTERPRISE = () => env.TEST_ENTERPRISE_OWNER_URL;
let small: string;
let retailer: string;

const SALES_TOOLS: [name: string, args: Record<string, unknown>][] = [
  ["describe_schema", {}],
  ["list_orders", {}],
  ["get_sales_summary", { group_by: "customer" }],
  ["answer_business_question", { question: "customers_by_city" }],
  ["compare_designs", { question: "customers_by_city" }],
];
const newOrder = (customer = "Alfa AS") => ({
  request_id: crypto.randomUUID(), customer, order_date: "2026-07-01", lines: [{ product: "Books", quantity: 1 }],
});

async function loadDecoy(orgId: string, url?: string) {
  await loadTinyCompany(orgId, url);
  await asOwner(async (client) => {
    await client.query("UPDATE customers SET name = 'WRONG ' || name, city = 'WRONG ' || city WHERE org_id = $1", [orgId]);
    await client.query("UPDATE staging.flat_sales SET customer_city = 'WRONG ' || customer_city WHERE org_id = $1", [orgId]);
    // One order less, so that a count from here is wrong as well.
    await client.query("DELETE FROM order_items WHERE org_id = $1 AND order_id = 4", [orgId]);
    await client.query("DELETE FROM orders WHERE org_id = $1 AND order_id = 4", [orgId]);
  }, url);
}
const orders = (orgId: string, url?: string) =>
  asOwner(async (client) => (await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n as number, url);
const setEntry = (orgId: string, tier: string, binding: string) =>
  asOwner((client) => client.query("UPDATE tenants SET tier = $2, binding = $3 WHERE org_id = $1", [orgId, tier, binding]));

/** Runs something while one of the two databases can't be reached. */
async function whileDown<T>(binding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE", run: () => Promise<T>): Promise<T> {
  const real = env[binding];
  const broken = new URL(real.connectionString);
  broken.port = "1";
  env[binding] = { connectionString: broken.href } as Hyperdrive;
  try {
    return await run();
  } finally {
    env[binding] = real;
  }
}

beforeAll(async () => {
  small = await connectAs("Small Distributor", "small@example.com");
  retailer = await connectAs("Large Retailer", "retailer@example.com");
  await setEntry(officeOf(retailer), "enterprise", "HYPERDRIVE_ENTERPRISE");
  await loadTinyCompany(officeOf(small));
  await loadTinyCompany(officeOf(retailer), ENTERPRISE());
  await loadDecoy(officeOf(small), ENTERPRISE());
  await loadDecoy(officeOf(retailer));
}, 60_000);
afterEach(() => vi.restoreAllMocks());

describe("each company's calls", () => {
  it.each(SALES_TOOLS)("%s reads only the company's own database", async (name, args) => {
    const [a, b] = [await callToolOk(name, args, small), await callToolOk(name, args, retailer)];
    expect(a.isError).toBeFalsy();
    expect(JSON.stringify([a, b])).not.toContain("WRONG");
    // Both have the same sales, so the same answer shows that no tool behaves differently on a tier.
    expect(b).toEqual(a);
  });

  it("create_order writes only to the company's own database", async () => {
    const before = [await orders(officeOf(small)), await orders(officeOf(small), ENTERPRISE()), await orders(officeOf(retailer)), await orders(officeOf(retailer), ENTERPRISE())];
    expect((await callToolOk("create_order", newOrder(), small)).isError).toBeFalsy();
    expect((await callToolOk("create_order", newOrder(), retailer)).isError).toBeFalsy();
    const after = [await orders(officeOf(small)), await orders(officeOf(small), ENTERPRISE()), await orders(officeOf(retailer)), await orders(officeOf(retailer), ENTERPRISE())];
    expect(after.map((n, i) => n - (before[i] ?? 0))).toEqual([1, 0, 0, 1]);
  });

  it("leave a log line that names the database they reached", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    await callToolOk("list_orders", {}, small);
    await callToolOk("list_orders", {}, retailer);
    expect(log.mock.calls).toEqual([
      ["database call", { orgId: officeOf(small), tier: "shared", database: "HYPERDRIVE", requestId: expect.any(String) }],
      ["database call", { orgId: officeOf(retailer), tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE", requestId: expect.any(String) }],
    ]);
  });
});

describe("when a database is down", () => {
  it("never sends the retailer to the shared tables", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await orders(officeOf(retailer));
    await whileDown("HYPERDRIVE_ENTERPRISE", async () => {
      for (const [name, args] of [...SALES_TOOLS, ["create_order", newOrder("WRONG Alfa AS")] as const]) {
        const result = await callToolOk(name, args, retailer);
        expect(result.isError, name).toBe(true);
        expect(result.content[0]?.text, name).toContain("the sales database didn't respond");
        expect(result.content[0]?.text, name).toContain("again in a moment");
        expect(JSON.stringify(result), name).not.toContain("WRONG");
      }
      // Nobody else notices.
      expect((await callToolOk("list_orders", {}, small)).isError).toBeFalsy();
    });
    expect(await orders(officeOf(retailer))).toBe(before);
    expect((await callToolOk("list_orders", {}, retailer)).isError).toBeFalsy();
  });

  it("refuses everyone's sales when the tier list can't be read, but still lists tools and staff", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await whileDown("HYPERDRIVE", async () => {
      for (const token of [small, retailer]) {
        const result = await callToolOk("list_orders", {}, token);
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain("Try again in a moment");
        expect((await rpc<{ tools: unknown[] }>("tools/list", {}, token)).result?.tools).toHaveLength(12);
        expect((await callToolOk("list_company_members", {}, token)).isError).toBeFalsy();
      }
    });
  });
});

describe("a tier list without a usable entry", () => {
  /** Changes the retailer's entry, tries every sales tool, and puts the entry back. */
  async function expectRefused(breakEntry: () => Promise<unknown>) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await orders(officeOf(retailer));
    await breakEntry();
    try {
      for (const [name, args] of [...SALES_TOOLS, ["create_order", newOrder("WRONG Alfa AS")] as const]) {
        const result = await callToolOk(name, args, retailer);
        expect(result.isError, name).toBe(true);
        expect(result.content[0]?.text, name).toMatch(/isn't connected to a sales database.*Don't retry/);
      }
      expect(await orders(officeOf(retailer))).toBe(before);
    } finally {
      await asOwner((client) => client.query(
        `INSERT INTO tenants (org_id, tier, binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
         ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, binding = excluded.binding`, [officeOf(retailer)]));
    }
  }

  it("is refused when the entry is missing, instead of guessing the shared tables", async () => {
    await expectRefused(() => asOwner((client) => client.query("DELETE FROM tenants WHERE org_id = $1", [officeOf(retailer)])));
  });

  it("is refused when the entry names a database this server doesn't have", async () => {
    await expectRefused(() => setEntry(officeOf(retailer), "enterprise", "HYPERDRIVE_NOT_HERE"));
    await expectRefused(() => setEntry(officeOf(retailer), "enterprise", "toString"));
  });
});

describe("a new office", () => {
  const entries = (orgId: string) =>
    asOwner(async (client) => (await client.query("SELECT tier, binding FROM tenants WHERE org_id = $1", [orgId])).rows);

  it("starts on the shared tier", async () => {
    expect(await entries(officeOf(small))).toEqual([{ tier: "shared", binding: "HYPERDRIVE" }]);
  });

  it("is finished by the next sign-in when the tier list couldn't be reached at sign-up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const email = "unlucky@example.com";
    const browser = new Browser();
    const members = () =>
      env.DB.prepare("select m.organizationId as id from member m join user u on u.id = m.userId where u.email = ?").bind(email).all<{ id: string }>();

    await whileDown("HYPERDRIVE", () => browser.signUp("Unlucky Partner", email).catch(() => null));
    expect((await members()).results).toEqual([]);

    await new Browser().submit("/sign-in", { email, password: "correct horse battery" });
    const { results } = await members();
    expect(results).toHaveLength(1);
    expect(await entries(results[0]?.id ?? "")).toEqual([{ tier: "shared", binding: "HYPERDRIVE" }]);
  });
});
