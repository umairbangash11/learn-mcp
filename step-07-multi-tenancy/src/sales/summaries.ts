import { REVENUE, SALES } from "./questions";

/*
 * The totals get_sales_summary can give. The parameters are the same as in
 * questions.ts: $1 the company, $2 and $3 the period, $4 how many rows.
 */
export const SUMMARIES = {
  month: {
    shows: "orders and revenue for each month, newest first.",
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue ${SALES}
GROUP BY month ORDER BY month DESC LIMIT $4`,
  },
  product: {
    shows: "each service's quantity sold and revenue, highest revenue first.",
    sql: `SELECT p.name AS product, g.name AS category, sum(i.quantity)::int AS quantity, ${REVENUE} AS revenue ${SALES}
GROUP BY p.product_id, p.name, g.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  customer: {
    shows: "each client's orders and revenue, highest revenue first.",
    sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue ${SALES}
GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
} as const;

export type SummaryGroup = keyof typeof SUMMARIES;
export const SUMMARY_GROUPS = Object.keys(SUMMARIES) as [SummaryGroup, ...SummaryGroup[]];

/** Everything in the period, however many rows the summary shows. */
export const TOTAL = `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(${REVENUE}, 0) AS revenue ${SALES}`;
