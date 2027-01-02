import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANOMALIES } from "../../db/anomalies.ts";
import { setCompany } from "../../db/company.ts";
import { runDemo } from "../../db/demo.ts";
import { findWaysAround, inspectIsolation } from "../../db/isolation.ts";
import { migrate } from "../../db/migrate.ts";
import { CONNECTOR } from "../../db/role.ts";
import { DEMO_COMPANY, seedCompany } from "../../db/seed.ts";
import { createDatabase, createMigratedDatabase, type OwnDatabase } from "./database.ts";

/** Parents before children. The test below fails if a table with an org_id is missing here. */
const TABLES = [
  "public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "staging.flat_sales",
  "staging.sales_1nf", "staging.orders_2nf", "staging.products_2nf", "staging.order_items_2nf", "public.tenants", "public.company_settings",
];
const [A, B] = ["office-a", "office-b"];

/*
 * The connector may do little, so for it most attempts fail for lack of a right and
 * would prove nothing about the policies. This role may do everything except skip
 * them: what stops it is row-level security alone.
 */
const EVERY_RIGHT = `test_every_right_${randomBytes(4).toString("hex")}`;

let database: OwnDatabase;
let owner: Client;
let user: Client;
const columns = new Map<string, string>();

beforeAll(async () => {
  database = await createMigratedDatabase();
  owner = database.client;
  for (const table of TABLES) {
    const { rows } = await owner.query<{ list: string }>(
      `SELECT string_agg(quote_ident(attname), ', ') AS list FROM pg_attribute
       WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'org_id'`,
      [table],
    );
    columns.set(table, rows[0]?.list ?? "");
    // The owner is a superuser here, so it can write for any company.
    for (const office of [A, B]) {
      await owner.query(`INSERT INTO ${table} (org_id, ${columns.get(table)}) SELECT $1, ${columns.get(table)} FROM ${table} WHERE org_id = $2`, [office, DEMO_COMPANY]);
    }
  }
  await owner.query(`CREATE ROLE ${EVERY_RIGHT} LOGIN PASSWORD 'test-only' NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public, staging TO ${EVERY_RIGHT};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ${TABLES.join(", ")} TO ${EVERY_RIGHT}`);
  user = await database.connect({ user: EVERY_RIGHT, password: "test-only" });
}, 60_000);
afterAll(async () => {
  await user?.end();
  await owner?.query(`DROP OWNED BY ${EVERY_RIGHT}; DROP ROLE ${EVERY_RIGHT}`);
  await database?.drop();
});

/** Runs one statement for a company, and undoes it. Returns the number of rows, or Postgres's error code. */
async function attempt(company: string | null, sql: string): Promise<number | string> {
  await user.query("BEGIN");
  try {
    if (company !== null) await setCompany(user, company);
    return (await user.query(sql)).rowCount ?? 0;
  } catch (error) {
    return (error as { code: string }).code;
  } finally {
    await user.query("ROLLBACK");
  }
}

/** Acts as office A against one table in every way there is, and returns whatever got through. */
async function leaks(table: string): Promise<string[]> {
  const found: string[] = [];
  const expectThat = async (what: string, company: string | null, sql: string, right: (result: number | string) => boolean) => {
    const result = await attempt(company, sql);
    if (!right(result)) found.push(`${table}: ${what} gave ${result}`);
  };
  const nothing = (result: number | string) => result === 0;
  const something = (result: number | string) => typeof result === "number" && result > 0;
  const refused = (result: number | string) => result === "42501";
  const list = columns.get(table);

  // First that A's own rows are there: a table where nobody sees anything would pass the rest.
  await expectThat("reading its own rows", A, `SELECT 1 FROM ${table} WHERE org_id = '${A}'`, something);
  await expectThat("changing its own rows", A, `UPDATE ${table} SET org_id = org_id`, something);

  await expectThat("reading without a filter", A, `SELECT 1 FROM ${table} WHERE org_id <> '${A}'`, nothing);
  await expectThat("changing another office's rows", A, `UPDATE ${table} SET org_id = org_id WHERE org_id <> '${A}'`, nothing);
  await expectThat("deleting another office's rows", A, `DELETE FROM ${table} WHERE org_id <> '${A}'`, nothing);
  await expectThat("adding a row for another office", A, `INSERT INTO ${table} (org_id, ${list}) SELECT '${B}', ${list} FROM ${table} WHERE org_id = '${A}' LIMIT 1`, refused);
  await expectThat("giving its rows to another office", A, `UPDATE ${table} SET org_id = '${B}'`, refused);
  await expectThat("emptying the table", A, `TRUNCATE ${table} CASCADE`, refused);

  await expectThat("reading with no company set", null, `SELECT 1 FROM ${table}`, nothing);
  await expectThat("reading with an empty company", "", `SELECT 1 FROM ${table}`, nothing);
  await expectThat("adding a row with no company set", null, `INSERT INTO ${table} (org_id, ${list}) SELECT '', ${list} FROM ${table}`, nothing);
  return found;
}
async function allLeaks(): Promise<string[]> {
  const found: string[] = [];
  for (const table of TABLES) found.push(...(await leaks(table)));
  return found;
}

/** Plants a bug, looks, and takes it out again. */
async function withBug<T>(plant: string, remove: string, look: () => Promise<T>): Promise<T> {
  await owner.query(plant);
  try {
    return await look();
  } finally {
    await owner.query(remove);
  }
}

describe("the data matrix", () => {
  it("covers every table with an org_id", async () => {
    const { rows } = await owner.query<{ name: string }>(
      "SELECT table_schema || '.' || table_name AS name FROM information_schema.columns WHERE column_name = 'org_id' ORDER BY 1",
    );
    expect(rows.map((r) => r.name)).toEqual([...TABLES].sort());
  });

  it.each(TABLES)("finds no way to another office's rows in %s", async (table) => {
    expect(await leaks(table)).toEqual([]);
  });

  it("catches a policy whose WITH CHECK is true", async () => {
    const found = await withBug(
      "ALTER POLICY one_company ON orders WITH CHECK (true)",
      "ALTER POLICY one_company ON orders WITH CHECK (org_id = current_setting('app.tenant_id', true))",
      allLeaks,
    );
    expect(found).toEqual([
      expect.stringContaining("public.orders: adding a row for another office"),
      expect.stringContaining("public.orders: giving its rows to another office"),
    ]);
  });

  it("catches a table whose row-level security was switched off", async () => {
    const found = await withBug("ALTER TABLE products DISABLE ROW LEVEL SECURITY", "ALTER TABLE products ENABLE ROW LEVEL SECURITY", allLeaks);
    expect(found).toContainEqual(expect.stringContaining("public.products: reading without a filter"));
  });
});

describe("the design check", () => {
  it("finds nothing wrong, and no way around the policies for the connector", async () => {
    expect(await inspectIsolation(owner)).toEqual([]);
    expect(await findWaysAround(owner, CONNECTOR)).toEqual([]);
  });

  it.each([
    ["WITH CHECK is true", "ALTER POLICY one_company ON orders WITH CHECK (true)", "ALTER POLICY one_company ON orders WITH CHECK (org_id = current_setting('app.tenant_id', true))"],
    ["isn't forced", "ALTER TABLE orders NO FORCE ROW LEVEL SECURITY", "ALTER TABLE orders FORCE ROW LEVEL SECURITY"],
    ["is off", "ALTER TABLE orders DISABLE ROW LEVEL SECURITY", "ALTER TABLE orders ENABLE ROW LEVEL SECURITY"],
    ["has 2 policies", "CREATE POLICY extra ON orders USING (true)", "DROP POLICY extra ON orders"],
    ["has 0 policies", "CREATE TABLE invoices (org_id text)", "DROP TABLE invoices"],
    ["may TRUNCATE", "GRANT TRUNCATE ON orders TO PUBLIC", "REVOKE TRUNCATE ON orders FROM PUBLIC"],
  ])("reports a table that %s", async (problem, plant, remove) => {
    expect((await withBug(plant, remove, () => inspectIsolation(owner))).join("\n")).toContain(problem);
    expect(await inspectIsolation(owner)).toEqual([]);
  });

  it.each([
    ["is SECURITY DEFINER", "CREATE FUNCTION peek() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM orders'", "DROP FUNCTION peek()"],
    ["without security_invoker", `CREATE VIEW peek AS SELECT * FROM orders; GRANT SELECT ON peek TO ${CONNECTOR}`, "DROP VIEW peek"],
    ["is a materialized view", `CREATE MATERIALIZED VIEW peek AS SELECT * FROM orders; GRANT SELECT ON peek TO ${CONNECTOR}`, "DROP MATERIALIZED VIEW peek"],
  ])("reports something the connector may use that %s", async (problem, plant, remove) => {
    expect((await withBug(plant, remove, () => findWaysAround(owner, CONNECTOR))).join("\n")).toContain(problem);
  });

  it("accepts a view with security_invoker", async () => {
    const plant = `CREATE VIEW peek WITH (security_invoker = true) AS SELECT * FROM orders; GRANT SELECT ON peek TO ${CONNECTOR}`;
    expect(await withBug(plant, "DROP VIEW peek", () => findWaysAround(owner, CONNECTOR))).toEqual([]);
  });
});

/*
 * Neon's owner role has BYPASSRLS, and the owner in these tests is a superuser, so
 * neither would notice a script that forgets to set the company. This owner can't
 * skip anything, so the migrations and scripts have to follow the policies.
 */
describe("an owner without BYPASSRLS", () => {
  const role = `test_owner_${randomBytes(4).toString("hex")}`;
  let own: OwnDatabase;
  let client: Client;
  beforeAll(async () => {
    own = await createDatabase();
    await own.client.query(`CREATE ROLE ${role} LOGIN PASSWORD 'test-only' CREATEROLE NOBYPASSRLS`);
    const { rows } = await own.client.query<{ name: string }>("SELECT quote_ident(current_database()) AS name");
    await own.client.query(`ALTER DATABASE ${rows[0]?.name} OWNER TO ${role}`);
    client = await own.connect({ user: role, password: "test-only" });
    await migrate(client, join(import.meta.dirname, "../../db/migrations"));
  }, 60_000);
  afterAll(async () => {
    await client?.end();
    await own?.drop();
    await owner.query(`DROP ROLE ${role}`);
  });

  it("sees nothing until it sets the company", async () => {
    expect((await client.query("SELECT 1 FROM orders")).rowCount).toBe(0);
    await client.query("BEGIN");
    await setCompany(client, DEMO_COMPANY);
    expect((await client.query("SELECT 1 FROM orders")).rowCount).toBe(87);
    await client.query("ROLLBACK");
    expect((await client.query("SELECT 1 FROM orders")).rowCount).toBe(0);
  });

  it("can still seed an office, and only once", async () => {
    expect(await seedCompany(client, "office-new-1")).toMatchObject({ orders: 87, order_items: 266, "staging.flat_sales": 256 });
    await expect(seedCompany(client, "office-new-1")).rejects.toThrow("already has sales data");
  });

  it("can still show the step 5 demonstrations", async () => {
    const [update] = Object.values(await runDemo(client, ANOMALIES));
    expect(update?.[0]?.rows).toHaveLength(2);
  });

  it("can't empty a table", async () => {
    await expect(client.query("TRUNCATE order_items")).rejects.toMatchObject({ code: "42501" });
  });
});
