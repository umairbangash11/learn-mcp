import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import { dataPeriodOutput, datesSwapped, nothingFound, periodInput, readDataPeriod } from "../sales/period";
import { QUESTION_NAMES, QUESTIONS, type Row } from "../sales/questions";
import { databaseUnavailable, isToolError, withStorage } from "./errors";
import { rowsAsText, rowSchema } from "./rows";

const inputSchema = z.object({
  question: z
    .enum(QUESTION_NAMES, { error: `question must be one of: ${QUESTION_NAMES.join(", ")}.` })
    .describe(QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].asks}`).join(" ")),
  ...periodInput,
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50.")
    .optional()
    .describe("The most rows to return, from 1 to 50. Leave it out for a sensible number for the question."),
});

const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  rows: z.array(rowSchema).describe("The answer. Money is in NOK without VAT."),
  moreRows: z.boolean().describe("true when there were more rows than the limit."),
  ...dataPeriodOutput,
});

/** Registers `answer_business_question`: a fixed query for each named question. */
export function registerAnswerBusinessQuestion(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a question about sales",
      description:
        "Answer one of a few named questions about the user's own company's sales: categories, order size, cities, new or inactive clients, and price changes. For totals by month, service or client use get_sales_summary, and for single orders use list_orders. Add dates for a period. For words like \"last month\", check dataTo in the result, because the newest order may be older than today. It can't run other queries or accept SQL: if no question fits, say so and offer the closest one. Money is in NOK without VAT.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      const swapped = datesSwapped(from, to);
      if (swapped) return swapped;

      const { sql, defaultLimit } = QUESTIONS[question];
      const wanted = limit ?? defaultLimit;
      const answer = await withStorage("answer_business_question", ctx, databaseUnavailable("answer the question"), () =>
        forTenant(ctx, async (query) => ({
          data: await readDataPeriod(query, ctx.orgId),
          // One extra row tells us whether there are more.
          rows: await query<Row>(sql, [ctx.orgId, from ?? null, to ?? null, wanted + 1]),
        })),
      );
      if (isToolError(answer)) return answer;

      const { dataFrom, dataTo } = answer.data;
      const rows = answer.rows.slice(0, wanted);
      const moreRows = answer.rows.length > wanted;
      let text = nothingFound(`${question} in that period`, answer.data);
      if (rows.length) {
        text = `${question}, NOK without VAT. Orders run from ${dataFrom} to ${dataTo}.\n${rowsAsText(rows)}`;
        if (moreRows) text += `\nThere are more rows: these are the first ${wanted}.`;
      }
      return { content: [{ type: "text", text }], structuredContent: { question, rows, moreRows, dataFrom, dataTo } };
    },
  );
}
