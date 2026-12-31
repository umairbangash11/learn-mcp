-- Second normal form (2NF): every column depends on the WHOLE key.
-- The key of staging.sales_1nf is (org_id, order_number, product_name), but:
--   order_date and the customer columns depend on the order alone;
--   product_category depends on the product alone.
-- Only quantity and unit_price need both, so each group gets its own table.

-- One row per order. The customer columns are still here: 3NF moves them.
CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

-- One row per product, sold or not.
CREATE TABLE staging.products_2nf (
  org_id           text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

-- One row per product on an order. The foreign keys refuse a line whose order
-- or product doesn't exist, and org_id in them keeps companies apart.
CREATE TABLE staging.order_items_2nf (
  org_id       text          NOT NULL,
  order_number text          NOT NULL,
  product_name text          NOT NULL,
  quantity     integer       NOT NULL CHECK (quantity > 0),
  unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_number, product_name),
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf,
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf
);

-- DISTINCT turns the repeated copies into one row. If two copies disagreed (one
-- order with two dates), both would remain and the primary key would refuse them.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf
SELECT DISTINCT org_id, product_name, product_category
FROM staging.sales_1nf;

INSERT INTO staging.order_items_2nf
SELECT org_id, order_number, product_name, quantity, unit_price
FROM staging.sales_1nf;
