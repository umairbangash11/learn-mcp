import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { CURRENCIES, readSettings, type Settings, settingsSchema, updateSettings } from "../tenant/settings";
import { databaseUnavailable, forbidden, isToolError, withStorage } from "./errors";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function describe({ currency, fiscal_year_start_month, sales_threshold }: Settings): string {
  return [
    `- Currency: ${currency}`,
    `- Fiscal year starts in: ${MONTHS[fiscal_year_start_month - 1]}`,
    `- Sales threshold: ${sales_threshold === null ? "none" : `${sales_threshold} ${currency}`}`,
  ].join("\n");
}

/** Registers `get_company_settings`: everyone in the office may read them. */
export function registerGetCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Show company settings",
      description:
        "Show the user's own company's settings: main currency, the month its fiscal year starts in, and its sales threshold. Use it when the user asks about these, or before working out a fiscal year. Recorded sales are always in NOK, whatever the currency setting says. A change made moments ago can take a few minutes to show.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const settings = await withStorage("get_company_settings", ctx, databaseUnavailable("read the settings"), () => readSettings(ctx));
      if (isToolError(settings)) return settings;
      return { content: [{ type: "text", text: `The company's settings:\n${describe(settings)}` }], structuredContent: { ...settings } };
    },
  );
}

const MONTH = "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December).";

const updateSchema = z
  .strictObject({
    currency: z
      .enum(CURRENCIES, { error: `currency must be one of ${CURRENCIES.join(", ")}.` })
      .optional()
      .describe("The new main currency. Leave it out to keep the current one."),
    fiscal_year_start_month: z
      .number({ error: MONTH })
      .int(MONTH)
      .min(1, MONTH)
      .max(12, MONTH)
      .optional()
      .describe("The month the fiscal year starts in, from 1 (January) to 12. Leave it out to keep the current one."),
    sales_threshold: z
      .number({ error: "sales_threshold must be a number of 0 or more, or null to remove it." })
      .min(0, "sales_threshold can't be negative.")
      .max(1_000_000_000, "sales_threshold can be at most 1000000000.")
      .multipleOf(0.01, "sales_threshold can have at most two decimals.")
      .nullable()
      .optional()
      .describe("The new sales threshold, in the company's currency. null removes it. Leave it out to keep the current one."),
  })
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), "Give at least one setting to change.");

/** Registers `update_company_settings`: partners only. */
export function registerUpdateCompanySettings(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings",
      description:
        "Change the user's own company's main currency, fiscal year start or sales threshold, for everyone in the company. Only partners may use this; it returns a 403 error for bookkeepers. Use it only when the user asks for the change. Settings you leave out stay as they are. Changing the currency converts nothing: recorded sales stay in NOK, and the threshold keeps its number, so ask whether that should change too.",
      inputSchema: updateSchema,
      outputSchema: settingsSchema,
      // Overwrites the earlier values. The same call twice gives the same settings.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (changes) => {
      if (ctx.role !== "admin") {
        return forbidden("only partners can change the company's settings, and this user is a bookkeeper. Don't retry; tell the user to ask a partner in their office");
      }
      const settings = await withStorage(
        "update_company_settings",
        ctx,
        "Couldn't confirm that the settings were saved, because the sales database didn't respond. Try the same call again in a moment: repeating it does no harm.",
        () => updateSettings(ctx, changes),
      );
      if (isToolError(settings)) return settings;
      return {
        content: [{ type: "text", text: `Saved. The company's settings are now:\n${describe(settings)}\nColleagues may still see the old ones for a few minutes.` }],
        structuredContent: { ...settings },
      };
    },
  );
}
