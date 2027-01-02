import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowLogin, CONNECTOR, connectorAddress, hasHyperdrive, hyperdriveRequest, inspectRole, setNewPassword, withEnvLine } from "../../db/role.ts";
import { DEMO_COMPANY } from "../../db/seed.ts";
import { createMigratedDatabase, type OwnDatabase } from "./database.ts";

let database: OwnDatabase;
let owner: Client;
let connector: Client;

beforeAll(async () => {
  database = await createMigratedDatabase();
  owner = database.client;
  connector = await database.connect({ user: CONNECTOR, password: process.env.TEST_CONNECTOR_PASSWORD ?? "" });
}, 30_000);
afterAll(async () => {
  await connector?.end();
  await database?.drop();
});

/** Runs SQL as the connector and returns Postgres's error code, or "allowed". Nothing is kept. */
async function attempt(sql: string): Promise<string> {
  await connector.query("BEGIN");
  try {
    await connector.query(sql);
    return "allowed";
  } catch (error) {
    return (error as { code: string }).code;
  } finally {
    await connector.query("ROLLBACK");
  }
}

/** "insufficient_privilege": the role has no right to do it. */
const DENIED = "42501";

describe("the connector role", () => {
  it("has no BYPASSRLS", async () => {
    const { rows } = await owner.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = $1", [CONNECTOR]);
    expect(rows).toEqual([{ rolbypassrls: false }]);
  });

  it("has exactly the rights it should have, and no others", async () => {
    expect((await inspectRole(owner)).problems).toEqual([]);
  });

  it("reads the sales and the old spreadsheet", async () => {
    for (const table of ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]) {
      expect(await attempt(`SELECT * FROM ${table} LIMIT 1`), table).toBe("allowed");
    }
  });

  it("can add an order with its lines", async () => {
    expect(
      await attempt(`
        WITH new_order AS (
          INSERT INTO orders (org_id, order_number, customer_id, order_date)
          SELECT org_id, 'TEST-1', customer_id, '2026-12-31' FROM customers WHERE org_id = '${DEMO_COMPANY}' LIMIT 1
          RETURNING order_id
        ) SELECT order_id FROM new_order`),
    ).toBe("allowed");
    expect(
      await attempt(`
        INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
        SELECT o.org_id, o.order_id, p.product_id, 1, p.price FROM orders AS o JOIN products AS p USING (org_id)
        WHERE NOT EXISTS (SELECT 1 FROM order_items AS i
          WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND i.product_id = p.product_id) LIMIT 1`),
    ).toBe("allowed");
  });

  it.each([
    ["change an order", "UPDATE orders SET order_date = '2020-01-01'"],
    ["change a past price", "UPDATE order_items SET unit_price = 0"],
    ["change a price", "UPDATE products SET price = 0"],
    ["delete orders", "DELETE FROM order_items"],
    ["empty a table", "TRUNCATE order_items"],
    ["add a client", "INSERT INTO customers (org_id, name, email, city) VALUES ('x', 'x', 'x', 'x')"],
    ["write to the old spreadsheet", "DELETE FROM staging.flat_sales"],
    ["read the other staging tables", "SELECT * FROM staging.orders_2nf"],
    ["read the migration log", "SELECT * FROM schema_migrations"],
    ["create a table", "CREATE TABLE oops (id int)"],
    ["create a table in staging", "CREATE TABLE staging.oops (id int)"],
    ["add a column", "ALTER TABLE orders ADD COLUMN oops int"],
    ["drop a table", "DROP TABLE order_items"],
    ["switch row-level security off", "ALTER TABLE orders DISABLE ROW LEVEL SECURITY"],
    ["put a new office on another tier", "INSERT INTO tenants (org_id, tier, binding) VALUES ('x', 'enterprise', 'HYPERDRIVE_ENTERPRISE')"],
    ["change a tier", "UPDATE tenants SET tier = 'enterprise', binding = 'HYPERDRIVE_ENTERPRISE'"],
    ["remove a company from the tier list", "DELETE FROM tenants"],
    ["create a role", "CREATE ROLE oops"],
    ["give itself BYPASSRLS", `ALTER ROLE ${CONNECTOR} BYPASSRLS`],
    ["become the owner", "SET ROLE postgres"],
  ])("can't %s", async (_, sql) => {
    expect(await attempt(sql)).toBe(DENIED);
  });
});

/*
 * Roles are shared by the whole test server, so these use roles of their own:
 * changing the real connector would disturb the tests running beside this one.
 */
describe("inspectRole", () => {
  const role = "test_too_powerful";
  afterAll(async () => {
    await owner.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
  });

  it("reports every right a role shouldn't have", async () => {
    await owner.query(`CREATE ROLE ${role} BYPASSRLS; GRANT pg_read_all_data TO ${role};
      GRANT CREATE ON SCHEMA public TO ${role}; GRANT TRUNCATE ON orders TO ${role};
      GRANT UPDATE (tier) ON tenants TO ${role}`);
    const { problems } = await inspectRole(owner, role, {});
    expect(problems).toContain(`${role} has rolbypassrls.`);
    expect(problems).toContain(`${role} is a member of pg_read_all_data.`);
    expect(problems).toContain(`${role} can create things in schema public.`);
    expect(problems).toContainEqual(expect.stringMatching(/^public\.orders: .*TRUNCATE.*should have nothing/));
    expect(problems).toContainEqual(expect.stringMatching(/^public\.tenants: .*UPDATE\(tier\).*should have nothing/));
    await expect(allowLogin(owner, role, {})).rejects.toThrow("still can't sign in");
    expect((await inspectRole(owner, role, {})).canLogin).toBe(false);
  });

  it("notices a missing right and a missing role", async () => {
    expect((await inspectRole(owner, CONNECTOR, { "public.gone": ["SELECT"] })).problems).toContainEqual(
      expect.stringContaining("public.gone: stockroom_connector has nothing, but should have SELECT."),
    );
    expect((await inspectRole(owner, "nobody_here")).problems[0]).toContain("doesn't exist");
  });
});

describe("setting the role up on a branch", () => {
  const role = "test_new_connector";
  afterAll(() => owner.query(`DROP ROLE ${role}`));

  it("keeps it signed out until it is allowed in", async () => {
    await owner.query(`CREATE ROLE ${role} NOLOGIN NOBYPASSRLS`);
    const password = await setNewPassword(owner, role);
    expect(password).toMatch(/^[\w-]{40,}$/);
    const signIn = async () => {
      const client = await database.connect({ user: role, password });
      await client.end();
    };
    await expect(signIn()).rejects.toMatchObject({ code: "28000" });
    await allowLogin(owner, role, {});
    await expect(signIn()).resolves.toBeUndefined();
  });

  const OWNER = "postgresql://neondb_owner:owner-pw@ep-example.neon.tech/neondb?sslmode=require";

  it("saves the connector's address, and never the owner's password", () => {
    const address = connectorAddress(OWNER, "new-pw_1");
    expect(address).toBe("postgresql://stockroom_connector:new-pw_1@ep-example.neon.tech/neondb?sslmode=require");
    expect(withEnvLine("# mine\r\nOTHER=1\r\nNAME=old\r\n", "NAME", address)).toBe(`# mine\nOTHER=1\nNAME="${address}"\n`);
    expect(withEnvLine("", "NAME", "x")).toBe('NAME="x"\n');
  });

  it("knows when Hyperdrive holds the live password, which then mustn't change", () => {
    const config = `HYPERDRIVE: bindings.hyperdrive({\n id: "${"a1".repeat(16)}",\n}),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({\n id: "${"0".repeat(32)}",\n}),`;
    expect(hasHyperdrive(config, "HYPERDRIVE")).toBe(true);
    expect(hasHyperdrive(config, "HYPERDRIVE_ENTERPRISE")).toBe(false);
    // Not found is no proof that it's free.
    expect(hasHyperdrive("", "HYPERDRIVE")).toBe(true);
  });

  it("asks Hyperdrive for the connector role, with caching off", () => {
    const request = hyperdriveRequest(OWNER, "new-pw_1");
    expect(request).not.toContain("owner");
    expect(JSON.parse(request)).toEqual({
      name: "learn-mcp-step-07",
      origin: { scheme: "postgres", host: "ep-example.neon.tech", port: 5432, database: "neondb", user: CONNECTOR, password: "new-pw_1" },
      caching: { disabled: true },
    });
  });
});
