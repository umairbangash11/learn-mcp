import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { readDatabase } from "../db/client";
import { QUESTION_NAMES, QUESTIONS, type Row } from "../sales/questions";
import { databaseUnavailable, isToolError, toolError, withStorage } from "./errors";
import { rowsAsText, rowSchema } from "./rows";

const day = (what: string) =>
  z.iso.date({ error: `${what} must be a real date written as YYYY-MM-DD, for example 2026-03-31.` }).optional();

const inputSchema = z.object({
  question: z
    .enum(QUESTION_NAMES, { error: `question must be one of: ${QUESTION_NAMES.join(", ")}.` })
    .describe(QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].asks}`).join(" ")),
  from: day("from").describe("First day to include, as YYYY-MM-DD. Leave it out to start at the oldest order."),
  to: day("to").describe("Last day to include, as YYYY-MM-DD. Leave it out to end at the newest order."),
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
  dataFrom: z.string().nullable().describe("The date of the company's oldest order, or null when it has none."),
  dataTo: z.string().nullable().describe("The date of the company's newest order. There is nothing after it."),
});

/** Registers `answer_business_question`: a fixed query for each named question. */
export function registerAnswerBusinessQuestion(server: McpServer, caller: Caller): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a question about sales",
      description:
        "Answer a question about the user's own company's sales: revenue, services, clients, prices or recent orders. Pick the named question that fits best, and add dates for a period. For words like \"last month\", check dataTo in the result, because the newest order may be older than today. It can't run other queries or accept SQL: if no question fits, say so and offer the closest one. Money is in NOK without VAT.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) return toolError(`from (${from}) is after to (${to}). Swap the two dates and try again.`);

      const { sql, defaultLimit } = QUESTIONS[question];
      const wanted = limit ?? defaultLimit;
      const answer = await withStorage("answer_business_question", caller, databaseUnavailable("answer the question"), () =>
        readDatabase(async (query) => {
          const [data] = await query<{ from: string | null; to: string | null }>(
            "SELECT min(order_date)::text AS from, max(order_date)::text AS to FROM orders WHERE org_id = $1",
            [caller.orgId],
          );
          // One extra row tells us whether there are more.
          const rows = await query<Row>(sql, [caller.orgId, from ?? null, to ?? null, wanted + 1]);
          return { rows, dataFrom: data?.from ?? null, dataTo: data?.to ?? null };
        }),
      );
      if (isToolError(answer)) return answer;

      const { dataFrom, dataTo } = answer;
      const rows = answer.rows.slice(0, wanted);
      const moreRows = answer.rows.length > wanted;
      let text: string;
      if (dataTo === null) text = "This company has no sales data yet, so there is nothing to answer from.";
      else if (rows.length === 0) text = `Nothing found for ${question} in that period. The company's orders run from ${dataFrom} to ${dataTo}.`;
      else {
        text = `${question}, NOK without VAT. Orders run from ${dataFrom} to ${dataTo}.\n${rowsAsText(rows)}`;
        if (moreRows) text += `\nThere are more rows: these are the first ${wanted}.`;
      }
      return { content: [{ type: "text", text }], structuredContent: { question, rows, moreRows, dataFrom, dataTo } };
    },
  );
}
