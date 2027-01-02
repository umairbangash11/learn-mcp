import type { Client } from "pg";
import { setCompany } from "./company.ts";

/** Every table that can hold a company's sales. */
const SALES_TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"];

export interface TierEntry {
  tier: string;
  binding: string;
}

/** Reads one company's entry. `client` must be connected to the shared database. */
export async function readEntry(client: Client, orgId: string): Promise<TierEntry | null> {
  await client.query("BEGIN READ ONLY");
  try {
    await setCompany(client, orgId);
    const { rows } = await client.query<TierEntry>("SELECT tier, binding FROM tenants WHERE org_id = $1", [orgId]);
    return rows[0] ?? null;
  } finally {
    await client.query("ROLLBACK");
  }
}

/**
 * Gives a company its own database. Only for a company without sales in the shared
 * tables: this doesn't move any, so they would seem to disappear.
 */
export async function makeEnterprise(client: Client, orgId: string, binding: string): Promise<void> {
  await client.query("BEGIN");
  try {
    await setCompany(client, orgId);
    const { rows } = await client.query<TierEntry>("SELECT tier, binding FROM tenants WHERE org_id = $1 FOR UPDATE", [orgId]);
    if (!rows[0]) throw new Error("No office with that ID is in the tier list. Sign up first, which creates the office.");
    if (rows[0].tier !== "shared") throw new Error(`That office is already on the ${rows[0].tier} tier. Nothing was changed.`);
    for (const table of SALES_TABLES) {
      const { rowCount } = await client.query(`SELECT 1 FROM ${table} WHERE org_id = $1 LIMIT 1`, [orgId]);
      if (rowCount) throw new Error(`That office has rows in the shared ${table}. Move them first. Nothing was changed.`);
    }
    await client.query("UPDATE tenants SET tier = 'enterprise', binding = $2 WHERE org_id = $1", [orgId, binding]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
