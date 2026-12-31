import type { Query } from "../db/client";

export interface NewOrder {
  requestId: string;
  /** The client's name or email address. */
  customer: string;
  date: string;
  lines: { product: string; quantity: number }[];
}

export interface RecordedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

export type Outcome =
  | { order: RecordedOrder; alreadyRecorded: boolean }
  /** Nothing was saved, and this is what to do about it. */
  | { problem: string };

/** Compares names without capitals. pg_c_utf8 knows letters such as Å and Ø on every server. */
const same = (column: string, value: string) => `lower(${column} COLLATE pg_c_utf8) = lower(${value} COLLATE pg_c_utf8)`;

/**
 * Records one order. Call it inside forTenant with write: true, so that the order and its
 * lines are saved together. Everything is checked before the first INSERT.
 */
export async function recordOrder(query: Query, orgId: string, order: NewOrder): Promise<Outcome> {
  // One new order at a time in each company: without this, two orders could get
  // the same number, or one request could be recorded twice. Other companies
  // don't wait. The lock ends with the transaction.
  await query("SELECT pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [orgId]);

  const customers = await query<{ id: string; name: string; email: string }>(
    `SELECT customer_id AS id, name, email FROM customers
     WHERE org_id = $1 AND (${same("name", "$2")} OR ${same("email", "$2")}) ORDER BY email LIMIT 10`,
    [orgId, order.customer],
  );
  const [customer] = customers;
  if (!customer) return { problem: await unknownCustomer(query, orgId, order.customer) };
  if (customers.length > 1) {
    return {
      problem: `Several clients are called "${order.customer}". Ask the user which one, then pass the email address as customer: ${customers.map((c) => c.email).join(", ")}.`,
    };
  }

  const found = await query<{ line: number; id: string; name: string }>(
    `SELECT wanted.line::int AS line, p.product_id AS id, p.name FROM unnest($2::text[]) WITH ORDINALITY AS wanted(name, line)
     JOIN products AS p ON p.org_id = $1 AND ${same("p.name", "wanted.name")} ORDER BY wanted.line`,
    [orgId, order.lines.map((l) => l.product)],
  );
  const unknown = order.lines.filter((_, i) => !found.some((f) => f.line === i + 1)).map((l) => `"${l.product}"`);
  if (unknown.length) return { problem: await unknownProducts(query, orgId, unknown) };
  const twice = found.filter((f, i) => found.findIndex((other) => other.id === f.id) !== i).map((f) => `"${f.name}"`);
  if (twice.length) {
    return { problem: `Each service can be on an order once, but these are there more than once: ${[...new Set(twice)].join(", ")}. Add up their quantities on one line.` };
  }
  // Two services whose names differ only in capitals: we can't know which one was meant.
  if (found.length !== order.lines.length) return { problem: "Two services have the same name apart from capitals, so it isn't clear which one to use. Ask the user." };

  const products = found.map((f) => f.id);
  const quantities = order.lines.map((l) => l.quantity);

  const [earlier] = await query<{ id: string; number: string; identical: boolean }>(
    `SELECT o.order_id AS id, o.order_number AS number,
       o.customer_id = $3 AND o.order_date = $4::date AND
       (SELECT array_agg(i.product_id || 'x' || i.quantity ORDER BY i.product_id) FROM order_items AS i
          WHERE i.org_id = o.org_id AND i.order_id = o.order_id)
       = (SELECT array_agg(w.product || 'x' || w.quantity ORDER BY w.product) FROM unnest($5::bigint[], $6::int[]) AS w(product, quantity))
       AS identical
     FROM orders AS o WHERE o.org_id = $1 AND o.request_id = $2`,
    [orgId, order.requestId, customer.id, order.date, products, quantities],
  );
  if (earlier) {
    if (earlier.identical) return { order: await readOrder(query, orgId, earlier.id), alreadyRecorded: true };
    return { problem: `That request_id was already used for a different order, ${earlier.number}. Make a new request_id for a new order.` };
  }

  const [created] = await query<{ id: string }>(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date, request_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING order_id AS id`,
    [orgId, await nextOrderNumber(query, orgId), customer.id, order.date, order.requestId],
  );
  if (!created) throw new Error("The new order got no ID.");
  // Today's price is copied from products, never taken from the caller. It stays
  // on the order when the price changes later (the exception to 3NF from step 5).
  const lines = await query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT p.org_id, $2, p.product_id, w.quantity, p.price
     FROM unnest($3::bigint[], $4::int[]) AS w(product, quantity)
     JOIN products AS p ON p.org_id = $1 AND p.product_id = w.product RETURNING product_id`,
    [orgId, created.id, products, quantities],
  );
  // Throwing here undoes the order too.
  if (lines.length !== products.length) throw new Error("Not every line of the order was saved.");
  return { order: await readOrder(query, orgId, created.id), alreadyRecorded: false };
}

/**
 * Continues the company's own series: after MN-1087 comes MN-1088, and after 0099
 * comes 0100. The series is that of the order added last. A first order is ORD-1001.
 */
async function nextOrderNumber(query: Query, orgId: string): Promise<string> {
  const [series] = await query<{ prefix: string; next: string; width: number }>(
    `WITH numbered AS (
       SELECT o.order_id, m[1] AS prefix, m[2] AS digits
       FROM orders AS o CROSS JOIN LATERAL regexp_match(o.order_number, '^(.*[^0-9]|)([0-9]{1,15})$') AS m
       WHERE o.org_id = $1 AND m IS NOT NULL
     )
     SELECT prefix, (max(digits::bigint) + 1)::text AS next, max(length(digits)) AS width FROM numbered
     WHERE prefix = (SELECT prefix FROM numbered ORDER BY order_id DESC LIMIT 1) GROUP BY prefix`,
    [orgId],
  );
  return series ? series.prefix + series.next.padStart(series.width, "0") : "ORD-1001";
}

async function readOrder(query: Query, orgId: string, orderId: string): Promise<RecordedOrder> {
  const [order] = await query<RecordedOrder>(
    `SELECT o.order_number, o.order_date::text AS order_date, c.name AS customer,
       json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price,
         'line_total', i.quantity * i.unit_price) ORDER BY p.name) AS lines,
       sum(i.quantity * i.unit_price)::float8 AS total
     FROM orders AS o
     JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
     JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE o.org_id = $1 AND o.order_id = $2 GROUP BY o.order_number, o.order_date, c.name`,
    [orgId, orderId],
  );
  if (!order) throw new Error("The order can't be read back.");
  return order;
}

/*
 * These two only ever look in the caller's own company. A client of another
 * company gives exactly the same answer as one that doesn't exist.
 */

async function unknownCustomer(query: Query, orgId: string, wanted: string): Promise<string> {
  // Clients that share a word with what was asked for. Short words such as AS would match everyone.
  const similar = await query<{ name: string }>(
    `SELECT name FROM customers WHERE org_id = $1 AND EXISTS (
       SELECT 1 FROM regexp_split_to_table(lower($2 COLLATE pg_c_utf8), '\\s+') AS word
       WHERE length(word) >= 3 AND position(word IN lower(name COLLATE pg_c_utf8)) > 0) ORDER BY name LIMIT 5`,
    [orgId, wanted],
  );
  const hint = similar.length
    ? `Did the user mean one of these: ${similar.map((c) => c.name).join(", ")}? Ask before you choose.`
    : "Ask the user for the client's exact name or email address. This tool can't add new clients.";
  return `No client is called "${wanted}". Nothing was recorded. ${hint}`;
}

async function unknownProducts(query: Query, orgId: string, unknown: string[]): Promise<string> {
  const products = await query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 30", [orgId]);
  const known = products.length ? `The services are: ${products.map((p) => p.name).join(", ")}.` : "This company has no services yet.";
  return `No service is called ${unknown.join(" or ")}. Nothing was recorded. ${known}`;
}
