import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import { recordOrder } from "../sales/new-order";
import { isToolError, toolError, withStorage } from "./errors";

/** The latest date it can be anywhere on Earth right now, so no time zone is refused its own today. */
const latestToday = () => new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);

// strictObject refuses a field that isn't here, such as a price, instead of quietly
// ignoring it: the user would otherwise think that their price was used.
const inputSchema = z.strictObject({
  request_id: z
    .guid("request_id must be a UUID, for example one made with crypto.randomUUID().")
    .describe("A new random UUID for each new order. If a call fails or its answer is lost, retry with the SAME one: the order is then never recorded twice."),
  customer: z
    .string()
    .trim()
    .min(1, "customer can't be empty.")
    .max(200, "customer can be at most 200 characters.")
    .describe("The client's full name or email address. The client must exist already."),
  order_date: z.iso
    .date({ error: "order_date must be a real date written as YYYY-MM-DD, for example 2026-03-31." })
    .refine((date) => date >= "2000-01-01", "order_date is before the year 2000. Check the year.")
    .refine((date) => date <= latestToday(), "order_date is in the future. An order can be dated today or earlier.")
    .describe("The day of the order, as YYYY-MM-DD. Today or earlier."),
  lines: z
    .array(
      z.strictObject({
        product: z.string().trim().min(1, "product can't be empty.").max(200, "product can be at most 200 characters.").describe("The service's full name."),
        quantity: z
          .number({ error: "quantity must be a whole number from 1 to 10000." })
          .int("quantity must be a whole number from 1 to 10000.")
          .min(1, "quantity must be at least 1.")
          .max(10_000, "quantity can be at most 10000."),
      }),
    )
    .min(1, "An order needs at least one line.")
    .max(50, "An order can have at most 50 lines.")
    .describe("The services on the order, each once. There is no price here: the server uses the company's current price."),
});

const outputSchema = z.object({
  order_number: z.string(),
  order_date: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
  total: z.number().describe("NOK without VAT."),
  alreadyRecorded: z.boolean().describe("true when this request_id had recorded the order before, so nothing new was added."),
});

/** Registers `create_order`: the only tool that writes. Anyone in the office may use it. */
export function registerCreateOrder(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record a new order for an existing client in the user's own company, at today's prices. Use it only when the user asks to add an order. First make sure that the client, date, services and quantities are what the user wants: this tool can't change or delete an order afterwards. It gives the order its number and returns the prices used. It can't add clients or services, or set a price or discount.",
      inputSchema,
      outputSchema,
      // Only adds, so it isn't destructive. Repeating a call with the same request_id adds nothing.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ request_id, customer, order_date, lines }) => {
      const outcome = await withStorage(
        "create_order",
        ctx,
        // The connection may have been lost just after saving, so don't claim that nothing was saved.
        "Couldn't confirm that the order was recorded, because the sales database didn't respond. Call create_order again in a moment with the same request_id and the same details: it can't be recorded twice.",
        () =>
          forTenant(ctx, (query) => recordOrder(query, ctx.orgId, { requestId: request_id, customer, date: order_date, lines }), {
            write: true,
          }),
      );
      if (isToolError(outcome)) return outcome;
      if ("problem" in outcome) return toolError(outcome.problem);

      const { order, alreadyRecorded } = outcome;
      const text = [
        alreadyRecorded
          ? `Order ${order.order_number} was already recorded by this request_id, so nothing was added. If the user wants a second, identical order, use a new request_id.`
          : `Recorded order ${order.order_number}.`,
        `${order.customer}, ${order.order_date}. Total ${order.total} NOK without VAT:`,
        ...order.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unit_price} = ${l.line_total}`),
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { ...order, alreadyRecorded } };
    },
  );
}
