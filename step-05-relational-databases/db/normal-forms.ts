import type { Demo } from "./demo.ts";

/** Before and after each normal form. runDemo() rolls back any change made here. */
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

export const SECOND_NORMAL_FORM: Demo = {
  "BEFORE: facts repeated because they need only part of the key": [
    {
      say: "Order MN-1031 has one date and one client, but they are written on every line.",
      sql: `SELECT order_number, product_name, order_date::text, customer_name, product_category, quantity, unit_price
FROM staging.sales_1nf
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1031'
ORDER BY product_name`,
    },
    {
      say: "Each product's category is written again on every sale.",
      sql: `SELECT product_name, product_category, count(*)::int AS times_written
FROM staging.sales_1nf
WHERE org_id = 'demo-mn-regnskap'
GROUP BY product_name, product_category
ORDER BY times_written DESC, product_name`,
    },
  ],
  "AFTER: each fact with the key it needs": [
    {
      say: "Three tables, and joined back together they give the same lines and the same total.",
      sql: `SELECT
  (SELECT count(*) FROM staging.orders_2nf   WHERE org_id = 'demo-mn-regnskap')::int AS orders,
  (SELECT count(*) FROM staging.products_2nf WHERE org_id = 'demo-mn-regnskap')::int AS products,
  count(*)::int AS order_lines,
  sum(i.quantity * i.unit_price) AS total_nok
FROM staging.order_items_2nf AS i
JOIN staging.orders_2nf   AS o ON o.org_id = i.org_id AND o.order_number = i.order_number
JOIN staging.products_2nf AS p ON p.org_id = i.org_id AND p.product_name = i.product_name
WHERE i.org_id = 'demo-mn-regnskap'`,
    },
    {
      say: "The insert anomaly is fixed: a product can exist before anyone buys it.",
      sql: `INSERT INTO staging.products_2nf (org_id, product_name, product_category)
VALUES ('demo-mn-regnskap', 'Sustainability report', 'Advisory')`,
    },
    {
      say: "New protection: an order line for a product that doesn't exist is refused.",
      sql: `INSERT INTO staging.order_items_2nf (org_id, order_number, product_name, quantity, unit_price)
VALUES ('demo-mn-regnskap', 'MN-1031', 'No such service', 1, 100)`,
      fails: true,
    },
  ],
  "NOT FIXED YET: facts about the client live on the order": [
    {
      say: "Elgtråkk Sport AS still has two cities, now once per order instead of once per line.",
      sql: `SELECT customer_city, count(*)::int AS orders
FROM staging.orders_2nf
WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'elgtrakk@example.com'
GROUP BY customer_city
ORDER BY customer_city`,
    },
    {
      say: "Delete the only order from Måneskinn Yoga AS: first its line, then the order.",
      sql: `DELETE FROM staging.order_items_2nf
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1066'`,
    },
    {
      say: "Then the order itself.",
      sql: `DELETE FROM staging.orders_2nf
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1066'`,
    },
    {
      say: "The service survives now, but the client is still lost.",
      sql: `SELECT
  (SELECT count(*) FROM staging.products_2nf
   WHERE org_id = 'demo-mn-regnskap' AND product_name = 'Company registration')::int AS service_rows_left,
  (SELECT count(*) FROM staging.orders_2nf
   WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'maneskinn@example.com')::int AS client_rows_left`,
    },
  ],
};

export const THIRD_NORMAL_FORM: Demo = {
  "BEFORE: the city depends on the client, not on the order": [
    {
      say: "Elgtråkk Sport AS has seven orders, so its city is written seven times, in two versions.",
      sql: `SELECT order_number, order_date::text, customer_name, customer_city
FROM staging.orders_2nf
WHERE org_id = 'demo-mn-regnskap' AND customer_email = 'elgtrakk@example.com'
ORDER BY order_date`,
    },
  ],
  "AFTER: five tables, each fact in one place": [
    {
      say: "The most recent order won, so the client has one row and one city.",
      sql: `SELECT name, email, city
FROM customers
WHERE org_id = 'demo-mn-regnskap' AND email = 'elgtrakk@example.com'`,
    },
    {
      say: "Nothing was lost: the same orders, lines and total.",
      sql: `SELECT
  (SELECT count(*) FROM customers  WHERE org_id = 'demo-mn-regnskap')::int AS customers,
  (SELECT count(*) FROM categories WHERE org_id = 'demo-mn-regnskap')::int AS categories,
  (SELECT count(*) FROM products   WHERE org_id = 'demo-mn-regnskap')::int AS products,
  count(DISTINCT o.order_id)::int AS orders,
  count(*)::int AS order_lines,
  sum(i.quantity * i.unit_price) AS total_nok
FROM order_items AS i
JOIN orders    AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN products  AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
WHERE i.org_id = 'demo-mn-regnskap'`,
    },
  ],
  "THE THREE ANOMALIES ARE GONE": [
    {
      say: "Update: Rimfrost Elektro AS moves to Harstad. One row changes, so no copy can be missed.",
      sql: `UPDATE customers
SET city = 'Harstad'
WHERE org_id = 'demo-mn-regnskap' AND email = 'rimfrost@example.com'`,
    },
    {
      say: "Insert: a client can be added before its first order.",
      sql: `INSERT INTO customers (org_id, name, email, city)
VALUES ('demo-mn-regnskap', 'Polkagris Godteri AS', 'polkagris@example.com', 'Oslo')`,
    },
    {
      say: "Delete: remove order MN-1066, first its line...",
      sql: `DELETE FROM order_items
WHERE org_id = 'demo-mn-regnskap'
  AND order_id = (SELECT order_id FROM orders WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1066')`,
    },
    {
      say: "...then the order.",
      sql: `DELETE FROM orders
WHERE org_id = 'demo-mn-regnskap' AND order_number = 'MN-1066'`,
    },
    {
      say: "The client and the service are both still there.",
      sql: `SELECT
  (SELECT city FROM customers WHERE org_id = 'demo-mn-regnskap' AND email = 'maneskinn@example.com') AS client_city,
  (SELECT price FROM products WHERE org_id = 'demo-mn-regnskap' AND name = 'Company registration') AS service_price`,
    },
    {
      say: "And a client who has orders can't be deleted by accident.",
      sql: `DELETE FROM customers
WHERE org_id = 'demo-mn-regnskap' AND email = 'elgtrakk@example.com'`,
      fails: true,
    },
  ],
  "THE COPY WE KEEP ON PURPOSE: order_items.unit_price": [
    {
      say: "What bookkeeping earned so far, and today's price.",
      sql: `SELECT p.price AS todays_price, min(i.unit_price) AS lowest_sold_at, sum(i.quantity * i.unit_price) AS earned
FROM products AS p
JOIN order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
WHERE p.org_id = 'demo-mn-regnskap' AND p.name = 'Bookkeeping (hour)'
GROUP BY p.price`,
    },
    {
      say: "The price goes up to 1050.",
      sql: `UPDATE products
SET price = 1050
WHERE org_id = 'demo-mn-regnskap' AND name = 'Bookkeeping (hour)'`,
    },
    {
      say: "Today's price changed, but what was earned did not.",
      sql: `SELECT p.price AS todays_price, min(i.unit_price) AS lowest_sold_at, sum(i.quantity * i.unit_price) AS earned
FROM products AS p
JOIN order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
WHERE p.org_id = 'demo-mn-regnskap' AND p.name = 'Bookkeeping (hour)'
GROUP BY p.price`,
    },
  ],
};
