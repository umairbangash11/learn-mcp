/*
 * The ten questions answer_business_question can answer. The model picks a name;
 * the SQL is written here and reviewed like any other code. Every value reaches
 * Postgres as a parameter:
 *   $1 the caller's company, from the verified token
 *   $2 and $3 the first and last day, or null for no limit
 *   $4 how many rows to return
 */
export interface Question {
  /** What the question answers, written for the model. */
  asks: string;
  sql: string;
  /** Rows to return when the model doesn't say. */
  defaultLimit: number;
}

/** Every order line with its order, client, product and category, for one company and period. */
const SALES = `
FROM order_items AS i
JOIN orders     AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
JOIN customers  AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN products   AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
JOIN categories AS g ON g.org_id = p.org_id AND g.category_id = p.category_id
WHERE i.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)`;

/** Added up exactly as numeric, then handed over as a plain number. */
const REVENUE = "sum(i.quantity * i.unit_price)::float8";

export const QUESTIONS = {
  monthly_revenue: {
    asks: "Orders and revenue for each month.",
    defaultLimit: 50,
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue ${SALES}
GROUP BY month ORDER BY month LIMIT $4`,
  },
  top_products: {
    asks: "Services that earned the most, with the quantity sold.",
    defaultLimit: 10,
    sql: `SELECT p.name AS product, g.name AS category, sum(i.quantity)::int AS quantity, ${REVENUE} AS revenue ${SALES}
GROUP BY p.product_id, p.name, g.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    asks: "Clients who bought for the most money.",
    defaultLimit: 10,
    sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue ${SALES}
GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    asks: "Revenue for each service category, and its share of the total.",
    defaultLimit: 50,
    sql: `SELECT g.name AS category, ${REVENUE} AS revenue,
  round(100 * sum(i.quantity * i.unit_price) / nullif(sum(sum(i.quantity * i.unit_price)) OVER (), 0), 1)::float8 AS percent_of_total ${SALES}
GROUP BY g.category_id, g.name ORDER BY revenue DESC, category LIMIT $4`,
  },
  average_order_value: {
    asks: "The average, smallest and largest order.",
    defaultLimit: 1,
    sql: `SELECT count(*)::int AS orders, round(avg(total), 2)::float8 AS average, min(total)::float8 AS smallest, max(total)::float8 AS largest
FROM (SELECT sum(i.quantity * i.unit_price) AS total ${SALES} GROUP BY o.order_id) AS per_order
HAVING count(*) > 0 LIMIT $4`,
  },
  customers_by_city: {
    asks: "How many clients ordered from each city, and what they spent.",
    defaultLimit: 50,
    sql: `SELECT c.city, count(DISTINCT c.customer_id)::int AS customers, ${REVENUE} AS revenue ${SALES}
GROUP BY c.city ORDER BY customers DESC, c.city LIMIT $4`,
  },
  new_customers_by_month: {
    asks: "How many clients placed their first ever order in each month.",
    defaultLimit: 50,
    // The first order is looked up over all time; only then does the period apply.
    sql: `SELECT to_char(first_order, 'YYYY-MM') AS month, count(*)::int AS new_customers
FROM (SELECT min(order_date) AS first_order FROM orders WHERE org_id = $1 GROUP BY customer_id) AS firsts
WHERE ($2::date IS NULL OR first_order >= $2::date) AND ($3::date IS NULL OR first_order <= $3::date)
GROUP BY month ORDER BY month LIMIT $4`,
  },
  inactive_customers: {
    asks: "Clients who ordered in the period, but not in its last 90 days. Without a `to` date, the period ends at the newest order.",
    defaultLimit: 10,
    sql: `WITH period_end AS (
  SELECT coalesce($3::date, (SELECT max(order_date) FROM orders WHERE org_id = $1)) AS day
)
SELECT c.name AS customer, c.city, max(o.order_date)::text AS last_order, period_end.day - max(o.order_date) AS days_since
FROM orders AS o
JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
CROSS JOIN period_end
WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2::date) AND o.order_date <= period_end.day
GROUP BY c.customer_id, c.name, c.city, period_end.day
HAVING period_end.day - max(o.order_date) > 90
ORDER BY days_since DESC, customer LIMIT $4`,
  },
  price_changes: {
    asks: "Services sold at more than one price, with the first and last sale at each price.",
    defaultLimit: 50,
    sql: `SELECT product, unit_price::float8 AS unit_price, first_sold::text, last_sold::text
FROM (
  SELECT p.name AS product, i.unit_price, min(o.order_date) AS first_sold, max(o.order_date) AS last_sold,
    count(*) OVER (PARTITION BY p.product_id) AS prices ${SALES}
  GROUP BY p.product_id, p.name, i.unit_price
) AS sold_at
WHERE prices > 1 ORDER BY product, first_sold LIMIT $4`,
  },
  latest_orders: {
    asks: "The most recent orders, with the client and the total.",
    defaultLimit: 10,
    sql: `SELECT o.order_number, o.order_date::text, c.name AS customer, count(*)::int AS lines, ${REVENUE} AS total ${SALES}
GROUP BY o.order_id, o.order_number, o.order_date, c.name ORDER BY o.order_date DESC, o.order_number DESC LIMIT $4`,
  },
} as const satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

/** One row of an answer. The columns depend on the question. */
export type Row = Record<string, string | number | null>;
