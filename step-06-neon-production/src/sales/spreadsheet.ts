import { QUESTIONS } from "./questions";
import { SUMMARIES } from "./summaries";

/*
 * The same questions, asked of the old spreadsheet (staging.flat_sales). This is
 * the best SQL can do there: a cell holding a list, such as '5; 4; 1', can't be
 * added up, so its money is left out. $1 is the caller's company.
 */
const REVENUE = `coalesce(sum(CASE WHEN quantity ~ '^[0-9]+$' AND unit_price ~ '^[0-9]+([.][0-9]+)?$'
  THEN quantity::numeric * unit_price::numeric END), 0)::float8`;

export const SPREADSHEET_QUESTIONS = {
  monthly_revenue: `SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_number)::int AS orders, ${REVENUE} AS revenue
FROM staging.flat_sales WHERE org_id = $1 GROUP BY month ORDER BY month DESC LIMIT 50`,
  top_products: `SELECT product_name AS product, product_category AS category,
  coalesce(sum(CASE WHEN quantity ~ '^[0-9]+$' THEN quantity::int END), 0)::int AS quantity, ${REVENUE} AS revenue
FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name, product_category ORDER BY revenue DESC, product LIMIT 50`,
  customers_by_city: `SELECT customer_city AS city, count(DISTINCT customer_email)::int AS customers, ${REVENUE} AS revenue
FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_city ORDER BY customers DESC, city LIMIT 50`,
} as const;

export type ComparableQuestion = keyof typeof SPREADSHEET_QUESTIONS;
export const COMPARABLE_QUESTIONS = Object.keys(SPREADSHEET_QUESTIONS) as [ComparableQuestion, ...ComparableQuestion[]];

/** The same questions, asked of the normalized tables. $2 and $3 are the period, and $4 the number of rows. */
export const TABLE_QUESTIONS: Record<ComparableQuestion, string> = {
  monthly_revenue: SUMMARIES.month.sql,
  top_products: SUMMARIES.product.sql,
  customers_by_city: QUESTIONS.customers_by_city.sql,
};

/** Facts about the spreadsheet that explain the differences. */
export const SPREADSHEET_FACTS = `SELECT
  count(*)::int AS lines,
  count(DISTINCT customer_email)::int AS clients,
  count(*) FILTER (WHERE product_name LIKE '%;%')::int AS list_rows,
  ${REVENUE} AS readable_revenue,
  (SELECT count(*) FROM (SELECT 1 FROM staging.flat_sales WHERE org_id = $1
     GROUP BY customer_email HAVING count(DISTINCT order_number) = 1) AS once)::int AS one_order_clients
FROM staging.flat_sales WHERE org_id = $1`;

export const CLIENTS_WITH_SEVERAL_CITIES = `SELECT max(customer_name) AS customer, string_agg(DISTINCT customer_city, ' and ' ORDER BY customer_city) AS cities
FROM staging.flat_sales WHERE org_id = $1
GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1 ORDER BY customer LIMIT 10`;
