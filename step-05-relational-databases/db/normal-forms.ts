import type { Demo } from "./demo.ts";

/** Before and after each normal form. These only read. */
export const FIRST_NORMAL_FORM: Demo = {
  "BEFORE: cells that hold a list": [
    {
      say: "Five rows have several services in one cell.",
      sql: `SELECT order_number, product_name, product_category, quantity, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap' AND product_name LIKE '%; %'
ORDER BY sheet_row`,
    },
    {
      say: "How much did the office sell? Postgres can't multiply a list.",
      sql: `SELECT sum(quantity::integer * unit_price::numeric) AS total
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap'`,
      fails: true,
    },
    {
      say: "How many orders include a VAT return? An exact search misses the lists.",
      sql: `SELECT
  count(*) FILTER (WHERE product_name = 'VAT return')::int AS exact_search,
  count(*) FILTER (WHERE product_name LIKE '%VAT return%')::int AS really
FROM staging.flat_sales
WHERE org_id = 'demo-mn-regnskap'`,
    },
  ],
  "AFTER: one value per cell": [
    {
      say: "Order MN-1019 was one row. Now each service has its own.",
      sql: `SELECT order_number, product_name, product_category, quantity, unit_price
FROM staging.sales_1nf
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1019'
ORDER BY product_name`,
    },
    {
      say: "The total and the exact search now work.",
      sql: `SELECT count(*)::int AS lines, count(DISTINCT order_number)::int AS orders,
  sum(quantity * unit_price) AS total_nok,
  count(*) FILTER (WHERE product_name = 'VAT return')::int AS vat_returns
FROM staging.sales_1nf
WHERE org_id = 'demo-mn-regnskap'`,
    },
    {
      say: "What 1NF does not fix: the client still has two cities.",
      sql: `SELECT customer_city, count(*)::int AS rows
FROM staging.sales_1nf
WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'elgtrakk@example.com'
GROUP BY customer_city
ORDER BY customer_city`,
    },
  ],
};
