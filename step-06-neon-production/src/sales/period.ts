import { z } from "zod";
import type { Query } from "../db/client";
import { toolError, type ToolErrorResult } from "../tools/errors";

/** The dates every sales tool takes, so they mean the same everywhere. Both ends are included. */
const day = (what: string) =>
  z.iso.date({ error: `${what} must be a real date written as YYYY-MM-DD, for example 2026-03-31.` }).optional();

export const periodInput = {
  from: day("from").describe("First day to include, as YYYY-MM-DD. Leave it out to start at the oldest order."),
  to: day("to").describe("Last day to include, as YYYY-MM-DD. Leave it out to end at the newest order."),
};

/** The dates every sales tool returns, so the model knows what "last month" can mean. */
export const dataPeriodOutput = {
  dataFrom: z.string().nullable().describe("The date of the company's oldest order, or null when it has none."),
  dataTo: z.string().nullable().describe("The date of the company's newest order. There is nothing after it."),
};

export interface DataPeriod {
  dataFrom: string | null;
  dataTo: string | null;
}

export function datesSwapped(from?: string, to?: string): ToolErrorResult | null {
  return from && to && from > to ? toolError(`from (${from}) is after to (${to}). Swap the two dates and try again.`) : null;
}

export async function readDataPeriod(query: Query, orgId: string): Promise<DataPeriod> {
  const [data] = await query<DataPeriod>(
    `SELECT min(order_date)::text AS "dataFrom", max(order_date)::text AS "dataTo" FROM orders WHERE org_id = $1`,
    [orgId],
  );
  return { dataFrom: data?.dataFrom ?? null, dataTo: data?.dataTo ?? null };
}

/** What to say when nothing was found: a company without sales is not the same as a search without results. */
export function nothingFound(what: string, { dataFrom, dataTo }: DataPeriod): string {
  return dataTo === null
    ? "This company has no sales data yet, so there is nothing to answer from."
    : `Nothing found for ${what}. The company's orders run from ${dataFrom} to ${dataTo}.`;
}
