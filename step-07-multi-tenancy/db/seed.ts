import type { Client } from "pg";
import { setCompany } from "./company.ts";

/** The made-up company the migrations load. Nobody can sign in to it. */
export const DEMO_COMPANY = "demo-mn-regnskap";

/** Parents before children, so every foreign key finds its row. */
const TABLES: [table: string, columns: string][] = [
  ["customers", "customer_id, name, email, city"],
  ["categories", "category_id, name"],
  ["products", "product_id, category_id, name, price"],
  ["orders", "order_id, order_number, customer_id, order_date"],
  ["order_items", "order_id, product_id, quantity, unit_price"],
  [
    "staging.flat_sales",
    "sheet_row, order_number, order_date, customer_name, customer_email, customer_city, product_name, product_category, quantity, unit_price",
  ],
];

/**
 * Copies the demo company's sales into one office, all or nothing. The numbers
 * used as keys can stay the same, because every key also holds the company.
 *
 * A transaction can only see one company at a time, so each table is read as the
 * demo company and then written as the office.
 * Returns how many rows each table got.
 */
export async function seedCompany(client: Client, orgId: string): Promise<Record<string, number>> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) throw new Error("That doesn't look like an office ID.");
  if (orgId === DEMO_COMPANY) throw new Error("That is the demo company itself.");

  await client.query("BEGIN");
  try {
    // One seed at a time for this office, so two runs can't both find it empty.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [orgId]);
    await setCompany(client, orgId);
    const { rows } = await client.query<{ used: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM customers WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM categories WHERE org_id = $1)
           OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS used`,
      [orgId],
    );
    if (rows[0]?.used) throw new Error("This office already has sales data, so nothing was copied.");

    const copied: Record<string, number> = {};
    for (const [table, columns] of TABLES) {
      // The table and column names are the constants above. Only the companies are values.
      await setCompany(client, DEMO_COMPANY);
      const { rows: demo } = await client.query<{ all: string }>(
        `SELECT coalesce(json_agg(t), '[]')::text AS all FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) AS t`,
        [DEMO_COMPANY],
      );
      await setCompany(client, orgId);
      const { rowCount } = await client.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)`,
        [orgId, demo[0]?.all],
      );
      copied[table] = rowCount ?? 0;
    }
    if (!copied.order_items) throw new Error("The demo company has no sales here. Run the migrations first.");
    await client.query("COMMIT");
    return copied;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
