import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import { type OrderFilters, packCursor, readOrders, unpackCursor } from "../sales/orders";
import { datesSwapped, nothingFound, periodInput, readDataPeriod } from "../sales/period";
import { databaseUnavailable, isToolError, toolError, withStorage } from "./errors";

const name = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} can't be empty. Leave it out to include all.`)
    .max(100, `${what} can be at most 100 characters.`)
    .optional();

const inputSchema = z.object({
  ...periodInput,
  customer: name("customer").describe("Only orders from clients whose name contains this text. Capital letters don't matter."),
  product: name("product").describe("Only orders that include a service whose name contains this text. Capital letters don't matter."),
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50: to see more, page through with nextCursor.")
    .default(20)
    .describe("How many orders to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(4000, "That isn't a cursor from this tool.")
    .optional()
    .describe("Leave this out for the first page. For the next page, pass nextCursor from the previous result and repeat the same filters."),
});

const outputSchema = z.object({
  orders: z
    .array(
      z.object({
        order_number: z.string(),
        order_date: z.string().describe("YYYY-MM-DD."),
        customer: z.string(),
        lines: z.number().describe("How many services are on the order."),
        total: z.number().describe("The whole order in NOK without VAT, also when the search was for one service."),
      }),
    )
    .describe("Newest first."),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page. null when there are no more orders."),
});

/** Registers `list_orders`: the orders one by one, a page at a time. */
export function registerListOrders(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the user's own company's orders, newest first, with date, client and total. Filter by period, client or service. Use it to find or browse orders. It returns one page: fetch more only if the user needs them. To add up sales, use get_sales_summary instead of adding up pages. Money is in NOK without VAT.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      const swapped = datesSwapped(from, to);
      if (swapped) return swapped;

      const filters: OrderFilters = { from: from ?? null, to: to ?? null, customer: customer ?? null, product: product ?? null };
      const after = cursor === undefined ? null : unpackCursor(cursor, filters, ctx);
      if (after === "unreadable") {
        return toolError("That cursor isn't valid. Pass nextCursor exactly as it was returned, or leave cursor out to start again.");
      }
      if (after === "other filters") {
        return toolError("That cursor belongs to a search with other filters. Repeat the same filters, or leave cursor out to start a new search.");
      }

      const found = await withStorage("list_orders", ctx, databaseUnavailable("list the orders"), () =>
        forTenant(ctx, async (query) => {
          const page = await readOrders(query, ctx.orgId, filters, after, limit);
          return { ...page, period: page.orders.length ? null : await readDataPeriod(query, ctx.orgId) };
        }),
      );
      if (isToolError(found)) return found;

      const { orders, next, period } = found;
      const nextCursor = next && packCursor(next, filters, ctx);
      let text: string;
      if (period) text = after ? "No more orders: that was the end of the list." : nothingFound("that search", period);
      else {
        text = `${orders.length} order(s), newest first, NOK without VAT:\n${orders
          .map((o) => `- ${o.order_number}, ${o.order_date}, ${o.customer}: ${o.total} (${o.lines} line(s))`)
          .join("\n")}`;
        if (nextCursor) text += `\nThere are more orders: call list_orders again with the same filters and cursor ${nextCursor}`;
      }
      return { content: [{ type: "text", text }], structuredContent: { orders, nextCursor } };
    },
  );
}
