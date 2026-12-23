import type { Demo } from "./demo.ts";

/*
 * What goes wrong when every fact is repeated on every row of staging.flat_sales.
 * These statements really change rows, but runDemo() always rolls them back.
 */
export const ANOMALIES: Demo = {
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
