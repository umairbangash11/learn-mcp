-- First normal form (1NF): every cell holds one value.
-- In staging.flat_sales, four columns break it on five rows: product_name,
-- product_category, quantity and unit_price can hold lists such as '5; 4; 1'.

CREATE TABLE staging.sales_1nf (
  org_id           text          NOT NULL,
  order_number     text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  -- One value per cell, so these can be real numbers at last.
  quantity         integer       NOT NULL CHECK (quantity > 0),
  unit_price       numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  -- A line is now identified by what it is, not by its place in the sheet.
  PRIMARY KEY (org_id, order_number, product_name)
);

-- unnest() walks the four lists side by side and returns one row per item. A
-- cell with a single value is a list of one. If the lists had different
-- lengths, the gap would be NULL and NOT NULL would stop the migration.
INSERT INTO staging.sales_1nf
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, quantity, unit_price)
SELECT
  f.org_id, f.order_number, f.order_date, f.customer_name, f.customer_email, f.customer_city,
  item.product_name, item.product_category, item.quantity::integer, item.unit_price::numeric(12,2)
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '; '),
  string_to_array(f.product_category, '; '),
  string_to_array(f.quantity, '; '),
  string_to_array(f.unit_price, '; ')
) AS item (product_name, product_category, quantity, unit_price);
