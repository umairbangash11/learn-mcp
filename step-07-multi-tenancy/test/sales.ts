import { env } from "cloudflare:workers";
import { Client } from "pg";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { claimsOf } from "./oauth";

export function officeOf(token: string): string {
  return claimsOf(token)[ORG_CLAIM] as string;
}

/** Writes test data as the database's owner. The server itself signs in as the connector role. */
export async function asOwner<T>(run: (client: Client) => Promise<T>, url = env.TEST_OWNER_URL): Promise<T> {
  const client = new Client({ connectionString: url });
  // Closing the socket makes pg report an error on Workers. A query that fails still throws.
  client.on("error", () => {});
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * A company small enough to check by hand. Totals: T-1 700, T-2 300, T-3 120,
 * T-4 1000, together 2120. In the spreadsheet T-1 is one row holding two
 * services, and Alfa's city is wrong on it.
 */
export async function loadTinyCompany(orgId: string, url?: string): Promise<void> {
  await asOwner(async (client) => {
    await client.query("BEGIN");
    const statements = [
      `INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
        ($1, 1, 'Alfa AS', 'alfa@example.com', 'Oslo'), ($1, 2, 'Beta AS', 'beta@example.com', 'Bergen'),
        ($1, 3, 'Gamma AS', 'gamma@example.com', 'Oslo')`,
      "INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Bookkeeping'), ($1, 2, 'Tax')",
      `INSERT INTO products (org_id, product_id, category_id, name, price) VALUES
        ($1, 1, 1, 'Books', 120), ($1, 2, 2, 'VAT', 500), ($1, 3, 2, 'Never sold', 1)`,
      `INSERT INTO orders (org_id, order_id, order_number, customer_id, order_date) VALUES
        ($1, 1, 'T-1', 1, '2026-01-10'), ($1, 2, 'T-2', 2, '2026-02-05'),
        ($1, 3, 'T-3', 1, '2026-06-20'), ($1, 4, 'T-4', 3, '2026-06-25')`,
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES
        ($1, 1, 1, 2, 100), ($1, 1, 2, 1, 500), ($1, 2, 1, 3, 100), ($1, 3, 1, 1, 120), ($1, 4, 2, 2, 500)`,
      `INSERT INTO staging.flat_sales VALUES
        ($1, 1, 'T-1', '2026-01-10', 'Alfa AS', 'alfa@example.com', 'Moss', 'Books; VAT', 'Bookkeeping; Tax', '2; 1', '100.00; 500.00'),
        ($1, 2, 'T-2', '2026-02-05', 'Beta AS', 'beta@example.com', 'Bergen', 'Books', 'Bookkeeping', '3', '100.00'),
        ($1, 3, 'T-3', '2026-06-20', 'Alfa AS', 'alfa@example.com', 'Oslo', 'Books', 'Bookkeeping', '1', '120.00'),
        ($1, 4, 'T-4', '2026-06-25', 'Gamma AS', 'gamma@example.com', 'Oslo', 'VAT', 'Tax', '2', '500.00')`,
    ];
    for (const sql of statements) await client.query(sql, [orgId]);
    await client.query("COMMIT");
  }, url);
}
