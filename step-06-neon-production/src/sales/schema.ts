import type { Query } from "../db/client";

/** The tables the model may know about, and what each is for. Anything else in the database stays unmentioned. */
const TABLES = {
  "public.customers": "The company's clients. One row per client.",
  "public.categories": "Groups of services, such as Tax or Payroll.",
  "public.products": "The services the company sells, with today's price.",
  "public.orders": "One row per order: which client, and when.",
  "public.order_items": "One row per service on an order, with the quantity and the price at the time of sale.",
  "staging.flat_sales": "The original spreadsheet, kept for comparison only. Facts are repeated, and some cells hold lists.",
} as const;

const NAMES = Object.keys(TABLES) as (keyof typeof TABLES)[];

export interface TableInfo {
  name: string;
  purpose: string;
  rows: number;
  columns: { name: string; type: string; required: boolean; note: string | null }[];
  rules: string[];
}

/** The design comes from Postgres itself, so it can't differ from the real tables. The row counts are the caller's own. */
export async function readSchema(query: Query, orgId: string): Promise<TableInfo[]> {
  const columns = await query<{ table: string; name: string; type: string; required: boolean; note: string | null }>(
    `SELECT n.nspname || '.' || t.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
       a.attnotnull AS required, col_description(t.oid, a.attnum) AS note
     FROM pg_class AS t
     JOIN pg_namespace AS n ON n.oid = t.relnamespace
     JOIN pg_attribute AS a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname || '.' || t.relname = ANY($1) ORDER BY a.attnum`,
    [NAMES],
  );
  // p = primary key, f = foreign key, u = unique, c = check.
  const rules = await query<{ table: string; rule: string }>(
    `SELECT n.nspname || '.' || t.relname AS table, pg_get_constraintdef(k.oid) AS rule
     FROM pg_constraint AS k
     JOIN pg_class AS t ON t.oid = k.conrelid
     JOIN pg_namespace AS n ON n.oid = t.relnamespace
     WHERE n.nspname || '.' || t.relname = ANY($1) AND k.contype IN ('p', 'f', 'u', 'c')
     ORDER BY position(k.contype::text IN 'pfuc'), k.conname`,
    [NAMES],
  );
  // The names in this SQL are the constants above; the company is a parameter.
  const counts = await query<{ table: string; rows: number }>(
    NAMES.map((name) => `SELECT '${name}' AS table, count(*)::int AS rows FROM ${name} WHERE org_id = $1`).join(" UNION ALL "),
    [orgId],
  );
  return NAMES.map((name) => ({
    name: name.replace("public.", ""),
    purpose: TABLES[name],
    rows: counts.find((c) => c.table === name)?.rows ?? 0,
    columns: columns.filter((c) => c.table === name).map(({ table: _, ...column }) => column),
    rules: rules.filter((r) => r.table === name).map((r) => r.rule),
  }));
}
