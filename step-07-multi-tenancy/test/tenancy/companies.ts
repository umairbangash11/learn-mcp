import { env } from "cloudflare:workers";
import { ORG_CLAIM } from "../../src/auth/create-auth";
import { callToolOk } from "../mcp";
import { claimsOf, connectAs, signedLike } from "../oauth";
import { asOwner, loadTinyCompany, officeOf } from "../sales";

/**
 * One company of the attack suite. Its mark is in everything it owns: staff, office,
 * clients, services and order numbers. So one look for the mark finds any leak.
 */
export interface Company {
  mark: string;
  /** A token for the company's partner. */
  token: string;
  orgId: string;
  /** Its own database, as the owner. */
  ownerUrl: string;
  /** Its database as the server reaches it: the connector role, with row-level security. */
  binding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
  /** A number nobody else has. */
  threshold: number;
}

/** Changes the names in a tiny company's sales, in one database. */
async function markSales(orgId: string, mark: string, url: string): Promise<void> {
  await loadTinyCompany(orgId, url);
  await asOwner(async (client) => {
    for (const sql of [
      "UPDATE customers SET name = $2 || ' ' || name, city = $2 || ' ' || city, email = lower($2) || '-' || email WHERE org_id = $1",
      "UPDATE products SET name = $2 || ' ' || name WHERE org_id = $1",
      "UPDATE categories SET name = $2 || ' ' || name WHERE org_id = $1",
      "UPDATE orders SET order_number = $2 || ' ' || order_number WHERE org_id = $1",
      `UPDATE staging.flat_sales SET customer_name = $2 || ' ' || customer_name, customer_city = $2 || ' ' || customer_city,
        product_name = $2 || ' ' || product_name, order_number = $2 || ' ' || order_number WHERE org_id = $1`,
    ]) await client.query(sql, [orgId, mark]);
  }, url);
}

export async function createCompany(mark: string, tier: "shared" | "enterprise", threshold: number): Promise<Company> {
  const token = await connectAs(`Partner ${mark}`, `partner@${mark.toLowerCase()}.example.com`);
  const orgId = officeOf(token);
  const dedicated = tier === "enterprise";
  if (dedicated) {
    await asOwner((c) => c.query("UPDATE tenants SET tier = 'enterprise', binding = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = $1", [orgId]));
  }
  const ownerUrl = dedicated ? env.TEST_ENTERPRISE_OWNER_URL : env.TEST_OWNER_URL;
  await markSales(orgId, mark, ownerUrl);
  await callToolOk("update_company_settings", { sales_threshold: threshold }, token);
  return { mark, token, orgId, ownerUrl, threshold, binding: dedicated ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE" };
}

/** Puts a company's rows in a database that isn't its own, as a mistake might. */
export const strayRows = ({ orgId, mark }: Company, url: string) => markSales(orgId, mark, url);

/** Puts someone in a company directly, and returns a token for it. */
export async function join(personal: string, { orgId }: Company, role: "admin" | "member"): Promise<string> {
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), orgId, claimsOf(personal).sub, role, new Date(Date.now() + 1000).toISOString()).run();
  return signedLike(personal, { [ORG_CLAIM]: orgId });
}

/** Everything a tool could change in one company, in both databases and the accounts. */
export async function stateOf({ orgId }: Company): Promise<unknown> {
  const sales = [];
  for (const url of [env.TEST_OWNER_URL, env.TEST_ENTERPRISE_OWNER_URL]) {
    sales.push(await asOwner(async (client) => [
      (await client.query("SELECT * FROM orders WHERE org_id = $1 ORDER BY order_id", [orgId])).rows,
      (await client.query("SELECT * FROM order_items WHERE org_id = $1 ORDER BY order_id, product_id", [orgId])).rows,
      (await client.query("SELECT * FROM company_settings WHERE org_id = $1", [orgId])).rows,
    ], url));
  }
  const accounts = await env.DB.batch([
    env.DB.prepare("select * from member where organizationId = ? order by id").bind(orgId),
    env.DB.prepare("select * from invitation where organizationId = ? order by id").bind(orgId),
  ]);
  return [sales, accounts.map((a) => a.results)];
}

/** Every tool, with input it accepts from this company. The suite fails when a tool is missing here. */
export const everyTool = ({ mark }: Company): [name: string, args: Record<string, unknown>][] => [
  ["describe_schema", {}],
  ["list_orders", {}],
  ["get_sales_summary", { group_by: "customer" }],
  ["answer_business_question", { question: "customers_by_city" }],
  ["compare_designs", { question: "customers_by_city" }],
  ["get_company_settings", {}],
  ["list_my_companies", {}],
  ["list_company_members", {}],
  ["create_order", {
    request_id: crypto.randomUUID(), customer: `${mark} Alfa AS`, order_date: "2026-07-01", lines: [{ product: `${mark} Books`, quantity: 1 }],
  }],
  ["update_company_settings", { fiscal_year_start_month: 7 }],
  ["invite_member", { email: "invited@example.com" }],
  // A temporary worker is in every company, so this always has somebody to remove.
  ["remove_member", { email: "temp@example.com" }],
];
