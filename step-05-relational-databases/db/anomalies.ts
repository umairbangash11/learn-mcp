import type { Client } from "pg";

/*
 * Shows what goes wrong when every fact is repeated on every row of
 * staging.flat_sales. It really changes rows, inside one transaction that is
 * always rolled back, so the table is the same afterwards.
 */

interface Step {
  say: string;
  sql: string;
  /** This statement is supposed to be refused. */
  fails?: boolean;
}

export const ANOMALIES: Record<string, Step[]> = {
  "UPDATE ANOMALY: one fact, many copies": [
    {
      say: "Where is Elgtråkk Sport AS? The spreadsheet already gives two answers.",
      sql: `SELECT customer_city, count(*)::int AS rows, min(order_date)::text AS first_order, max(order_date)::text AS last_order
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'elgtrakk@example.com'
GROUP BY customer_city
ORDER BY customer_city`,
    },
    {
      say: "Now Rimfrost Elektro AS moves to Harstad, and someone corrects only the newest order.",
      sql: `UPDATE staging.flat_sales
SET customer_city = 'Harstad'
WHERE org_id = 'demo-mn-regnskap'
  AND order_number = (
    SELECT order_number FROM staging.flat_sales
    WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'rimfrost@example.com'
    ORDER BY order_date DESC LIMIT 1
  )`,
    },
    {
      say: "A second client now has two cities too.",
      sql: `SELECT customer_city, count(*)::int AS rows
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'rimfrost@example.com'
GROUP BY customer_city
ORDER BY customer_city`,
    },
  ],
  "INSERT ANOMALY: no sale, no service": [
    {
      say: "The office wants to offer a new service before anyone has bought it.",
      sql: `INSERT INTO staging.flat_sales (org_id, sheet_row, product_name, product_category, unit_price)
VALUES ('demo-mn-regnskap', 9999, 'Sustainability report', 'Advisory', '7500.00')`,
      fails: true,
    },
  ],
  "DELETE ANOMALY: remove an order, lose a client and a service": [
    {
      say: "Order MN-1066 is the only order from Måneskinn Yoga AS, and the only sale of Company registration.",
      sql: `SELECT order_number, customer_name, customer_city, product_name, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap'
  AND (customer_email = 'maneskinn@example.com' OR product_name = 'Company registration')`,
    },
    {
      say: "The order was a mistake, so someone deletes it.",
      sql: `DELETE FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1066'`,
    },
    {
      say: "The client's details and the service's price went with it.",
      sql: `SELECT
  count(*) FILTER (WHERE customer_email = 'maneskinn@example.com')::int AS client_rows_left,
  count(*) FILTER (WHERE product_name = 'Company registration')::int AS service_rows_left
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap'`,
    },
  ],
};

export interface Outcome {
  say: string;
  sql: string;
  rows: Record<string, unknown>[];
  /** What happened, for a statement that returns no rows. */
  result: string;
}

export async function showAnomalies(client: Client): Promise<Record<string, Outcome[]>> {
  const shown: Record<string, Outcome[]> = {};
  await client.query("BEGIN");
  try {
    for (const [title, steps] of Object.entries(ANOMALIES)) {
      const outcomes: Outcome[] = [];
      for (const { say, sql, fails } of steps) {
        // A refused statement would end the transaction, so mark a point to return to.
        if (fails) await client.query("SAVEPOINT before_failure");
        try {
          const { rows, command, rowCount } = await client.query(sql);
          if (fails) throw new Error("This statement should have been refused.");
          outcomes.push({ say, sql, rows, result: `${command}: ${rowCount} row(s)` });
        } catch (error) {
          if (!fails || !(error as { code?: string }).code) throw error;
          await client.query("ROLLBACK TO SAVEPOINT before_failure");
          outcomes.push({ say, sql, rows: [], result: `Refused: ${(error as Error).message}` });
        }
      }
      shown[title] = outcomes;
    }
    return shown;
  } finally {
    await client.query("ROLLBACK");
  }
}

export function printAnomalies(shown: Record<string, Outcome[]>): void {
  for (const [title, outcomes] of Object.entries(shown)) {
    console.log(`\n=== ${title}`);
    for (const { say, sql, rows, result } of outcomes) {
      console.log(`\n${say}\n\n${sql};\n`);
      if (rows.length) console.table(rows);
      else console.log(`-> ${result}`);
    }
  }
}
