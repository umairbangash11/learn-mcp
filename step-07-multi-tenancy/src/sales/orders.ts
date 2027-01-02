import { createHash } from "node:crypto";
import { z } from "zod";
import type { Query } from "../db/client";

export interface OrderFilters {
  from: string | null;
  to: string | null;
  /** Part of the client's name. */
  customer: string | null;
  /** Part of the name of a service on the order. */
  product: string | null;
}

/** Where a page ended: the last order on it. */
export interface Position {
  date: string;
  number: string;
}

export interface OrderRow {
  order_number: string;
  order_date: string;
  customer: string;
  lines: number;
  total: number;
}

/**
 * One page, newest first. $6 and $7 are the last order of the page before, and
 * only orders after it in the list count. Unlike OFFSET, that never repeats or
 * skips an order when someone adds one between two pages, and page 100 is as
 * fast as page 1. An order number is unique in a company, so no two orders tie.
 *
 * pg_c_utf8 makes lower() understand letters such as Å and Ø on every server.
 * position() looks for plain text, so % and _ in a name mean nothing special.
 */
const PAGE = `SELECT o.order_number, o.order_date::text AS order_date, c.name AS customer, t.lines, t.total
FROM orders AS o
JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
CROSS JOIN LATERAL (
  SELECT count(*)::int AS lines, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
  FROM order_items AS i WHERE i.org_id = o.org_id AND i.order_id = o.order_id
) AS t
WHERE o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)
  AND ($4::text IS NULL OR position(lower($4 COLLATE pg_c_utf8) IN lower(c.name COLLATE pg_c_utf8)) > 0)
  AND ($5::text IS NULL OR EXISTS (
    SELECT 1 FROM order_items AS i JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
    WHERE i.org_id = o.org_id AND i.order_id = o.order_id
      AND position(lower($5 COLLATE pg_c_utf8) IN lower(p.name COLLATE pg_c_utf8)) > 0))
  AND ($6::date IS NULL OR (o.order_date, o.order_number) < ($6::date, $7::text))
ORDER BY o.order_date DESC, o.order_number DESC LIMIT $8`;

export async function readOrders(
  query: Query,
  orgId: string,
  { from, to, customer, product }: OrderFilters,
  after: Position | null,
  limit: number,
): Promise<{ orders: OrderRow[]; next: Position | null }> {
  // One extra row tells us whether there is another page.
  const rows = await query<OrderRow>(PAGE, [orgId, from, to, customer, product, after?.date ?? null, after?.number ?? null, limit + 1]);
  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  return { orders, next: rows.length > limit && last ? { date: last.order_date, number: last.order_number } : null };
}

const cursorSchema = z.tuple([z.iso.date(), z.string().max(200), z.string(), z.string()]);

/** Whom a cursor is for. A hash, so that the cursor shows nobody's IDs. */
type Owner = { orgId: string; userId: string };
const ownerMark = ({ orgId, userId }: Owner) => createHash("sha256").update(JSON.stringify([orgId, userId])).digest("base64url");

const fingerprint = ({ from, to, customer, product }: OrderFilters) => JSON.stringify([from, to, customer, product]);

/**
 * A cursor is the position, the filters and the person it belongs to, packed into one
 * word. It isn't a secret and gives no rights: the company always comes from the token,
 * so even a forged cursor only moves around in the caller's own orders. A borrowed one
 * is refused anyway, because its position means nothing in another company.
 */
export function packCursor({ date, number }: Position, filters: OrderFilters, owner: Owner): string {
  return Buffer.from(JSON.stringify([date, number, fingerprint(filters), ownerMark(owner)])).toString("base64url");
}

export function unpackCursor(cursor: string, filters: OrderFilters, owner: Owner): Position | "unreadable" | "other filters" {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    return "unreadable";
  }
  const { data } = cursorSchema.safeParse(value);
  if (!data) return "unreadable";
  const [date, number, madeFor, madeBy] = data;
  // Not "someone else's": the caller needn't know that it ever was a real one.
  if (madeBy !== ownerMark(owner)) return "unreadable";
  return madeFor === fingerprint(filters) ? { date, number } : "other filters";
}
