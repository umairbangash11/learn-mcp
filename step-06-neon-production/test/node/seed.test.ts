import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_COMPANY, seedCompany } from "../../db/seed.ts";
import { createDatabase, createMigratedDatabase, type OwnDatabase } from "./database.ts";

let database: OwnDatabase;
let client: Client;
beforeAll(async () => {
  database = await createMigratedDatabase();
  client = database.client;
});
afterAll(() => database.drop());

/** Everything about a company's sales except the company itself. */
async function sales(orgId: string) {
  const { rows } = await client.query(
    `SELECT o.order_number, o.order_date::text, c.name AS customer, c.city, p.name AS product, g.name AS category, i.quantity, i.unit_price
     FROM order_items i JOIN orders o USING (org_id, order_id) JOIN customers c USING (org_id, customer_id)
     JOIN products p USING (org_id, product_id) JOIN categories g USING (org_id, category_id)
     WHERE org_id = $1 ORDER BY 1, 5`,
    [orgId],
  );
  return rows;
}

describe("seedCompany", () => {
  it("gives an office its own full copy of the demo sales", async () => {
    expect(await seedCompany(client, "office-kari-1")).toEqual({
      customers: 20, categories: 5, products: 8, orders: 87, order_items: 266, "staging.flat_sales": 256,
    });
    const copy = await sales("office-kari-1");
    expect(copy).toHaveLength(266);
    expect(copy).toEqual(await sales(DEMO_COMPANY));
  });

  it("refuses to run twice, and changes nothing the second time", async () => {
    await seedCompany(client, "office-twice-1");
    await expect(seedCompany(client, "office-twice-1")).rejects.toThrow("already has sales data");
    expect(await sales("office-twice-1")).toHaveLength(266);
  });

  it("keeps the copies apart: changing one office leaves the others alone", async () => {
    await seedCompany(client, "office-apart-1");
    await client.query("UPDATE customers SET city = 'Harstad' WHERE org_id = 'office-apart-1'");
    expect((await sales(DEMO_COMPANY)).some((row) => row.city === "Harstad")).toBe(false);
  });

  it("copies once when two runs start together", async () => {
    const other = await database.connect();
    const results = await Promise.allSettled([seedCompany(client, "office-race-1"), seedCompany(other, "office-race-1")]);
    await other.end();
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await sales("office-race-1")).toHaveLength(266);
  });

  it("still lets the office add a new client afterwards", async () => {
    await seedCompany(client, "office-new-1");
    const { rowCount } = await client.query(
      "INSERT INTO customers (org_id, name, email, city) VALUES ('office-new-1', 'Ny Kunde AS', 'ny@example.com', 'Oslo')",
    );
    expect(rowCount).toBe(1);
  });

  it("refuses the demo company, an ID that isn't one, and a database without the migrations", async () => {
    await expect(seedCompany(client, DEMO_COMPANY)).rejects.toThrow("the demo company itself");
    await expect(seedCompany(client, "x'; DROP TABLE orders")).rejects.toThrow("doesn't look like an office ID");
    const empty = await createDatabase();
    await expect(seedCompany(empty.client, "office-empty-1")).rejects.toMatchObject({ code: "42P01" });
    await empty.drop();
  });
});
