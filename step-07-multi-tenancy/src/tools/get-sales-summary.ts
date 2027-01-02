import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import { dataPeriodOutput, datesSwapped, nothingFound, periodInput, readDataPeriod } from "../sales/period";
import type { Row } from "../sales/questions";
import { SUMMARIES, SUMMARY_GROUPS, TOTAL } from "../sales/summaries";
import { databaseUnavailable, isToolError, withStorage } from "./errors";
import { rowsAsText, rowSchema } from "./rows";

const inputSchema = z.object({
  group_by: z
    .enum(SUMMARY_GROUPS, { error: `group_by must be one of: ${SUMMARY_GROUPS.join(", ")}.` })
    .describe(SUMMARY_GROUPS.map((group) => `${group}: ${SUMMARIES[group].shows}`).join(" ")),
  ...periodInput,
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .default(12)
    .describe("The most rows to return, from 1 to 50. Defaults to 12. The total always covers everything."),
});

const outputSchema = z.object({
  group_by: z.enum(SUMMARY_GROUPS),
  rows: z.array(rowSchema).describe("One row per month, service or client. Revenue is in NOK without VAT."),
  moreRows: z.boolean().describe("true when there were more rows than the limit."),
  total: z
    .object({ orders: z.number(), revenue: z.number() })
    .describe("Everything in the period, including rows left out by the limit. An order can count in several rows, so don't add up the rows' orders."),
  ...dataPeriodOutput,
});

/** Registers `get_sales_summary`: totals, so the model never has to add up pages of orders. */
export function registerGetSalesSummary(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Add up the user's own company's sales by month, product (service) or customer (client), with the overall total. Use it for revenue per month, the best-selling services, the best clients, or total sales in a period. For words like \"last month\", check dataTo in the result, because the newest order may be older than today. To see single orders, use list_orders. Money is in NOK without VAT.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ group_by, from, to, limit }) => {
      const swapped = datesSwapped(from, to);
      if (swapped) return swapped;

      const period = [ctx.orgId, from ?? null, to ?? null];
      const found = await withStorage("get_sales_summary", ctx, databaseUnavailable("add up the sales"), () =>
        forTenant(ctx, async (query) => ({
          // One extra row tells us whether there are more.
          rows: await query<Row>(SUMMARIES[group_by].sql, [...period, limit + 1]),
          total: (await query<{ orders: number; revenue: number }>(TOTAL, period))[0] ?? { orders: 0, revenue: 0 },
          data: await readDataPeriod(query, ctx.orgId),
        })),
      );
      if (isToolError(found)) return found;

      const { total, data } = found;
      const rows = found.rows.slice(0, limit);
      const moreRows = found.rows.length > limit;
      let text = nothingFound("that period", data);
      if (rows.length) {
        text = `Sales by ${group_by}, NOK without VAT. Total: ${total.revenue} from ${total.orders} order(s). Orders run from ${data.dataFrom} to ${data.dataTo}.\n${rowsAsText(rows)}`;
        if (moreRows) text += `\nThere are more rows: these are the first ${limit}. The total covers all of them.`;
      }
      return { content: [{ type: "text", text }], structuredContent: { group_by, rows, moreRows, total, ...data } };
    },
  );
}
