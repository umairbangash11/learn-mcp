import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import type { Row } from "../sales/questions";
import {
  CLIENTS_WITH_SEVERAL_CITIES,
  COMPARABLE_QUESTIONS,
  SPREADSHEET_FACTS,
  SPREADSHEET_QUESTIONS,
  TABLE_QUESTIONS,
} from "../sales/spreadsheet";
import { databaseUnavailable, isToolError, withStorage } from "./errors";
import { rowAsText, rowSchema } from "./rows";

const inputSchema = z.object({
  question: z
    .enum(COMPARABLE_QUESTIONS, { error: `question must be one of: ${COMPARABLE_QUESTIONS.join(", ")}.` })
    .describe(
      "The question to ask of both designs. customers_by_city shows clients with two cities; monthly_revenue and top_products show money lost in cells that hold lists.",
    ),
});

const outputSchema = z.object({
  question: z.enum(COMPARABLE_QUESTIONS),
  sameRows: z.number().describe("How many rows are identical in both answers."),
  differences: z
    .array(
      z.object({
        key: z.string().describe("The month, service or city the row is about."),
        spreadsheet: rowSchema.nullable().describe("The spreadsheet's answer, or null when it has no such row."),
        tables: rowSchema.nullable().describe("The normalized tables' answer, or null when they have no such row."),
      }),
    )
    .describe("Rows where the two designs disagree. The tables are the correct ones."),
  anomalies: z.array(
    z.object({
      kind: z.enum(["lists in cells", "update", "insert", "delete"]),
      finding: z.string().describe("What the spreadsheet design causes, with numbers from the user's own data."),
    }),
  ),
});

interface Facts {
  lines: number;
  clients: number;
  list_rows: number;
  readable_revenue: number;
  one_order_clients: number;
}

/** Lines the two answers up by their first column and keeps the rows that disagree. */
export function findDifferences(spreadsheet: Row[], tables: Row[]) {
  const byKey = (rows: Row[]) => new Map(rows.map((row) => [String(Object.values(row)[0]), row]));
  const [left, right] = [byKey(spreadsheet), byKey(tables)];
  const keys = [...new Set([...right.keys(), ...left.keys()])];
  const differences = keys
    .map((key) => ({ key, spreadsheet: left.get(key) ?? null, tables: right.get(key) ?? null }))
    .filter((d) => !d.spreadsheet || !d.tables || rowAsText(d.spreadsheet) !== rowAsText(d.tables));
  return { differences, sameRows: keys.length - differences.length };
}

/** Registers `compare_designs`: why the sales left the spreadsheet. */
export function registerCompareDesigns(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database",
      description:
        "Ask one question of both the company's old sales spreadsheet and its normalized tables, and show where the answers disagree and why. Use it when the user asks why the spreadsheet gave a wrong or double answer (for example a client with two cities), or why the data was split into tables. For the plain answer to a sales question, use answer_business_question. It covers all dates and doesn't accept SQL.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const found = await withStorage("compare_designs", ctx, databaseUnavailable("compare the two designs"), () =>
        forTenant(ctx, async (query) => {
          const company = [ctx.orgId];
          const [facts] = await query<Facts>(SPREADSHEET_FACTS, company);
          return {
            facts,
            spreadsheet: await query<Row>(SPREADSHEET_QUESTIONS[question], company),
            tables: await query<Row>(TABLE_QUESTIONS[question], [ctx.orgId, null, null, 50]),
            severalCities: await query<{ customer: string; cities: string }>(CLIENTS_WITH_SEVERAL_CITIES, company),
            revenue: await query<{ total: number }>(
              "SELECT coalesce(sum(quantity * unit_price), 0)::float8 AS total FROM order_items WHERE org_id = $1",
              company,
            ),
          };
        }),
      );
      if (isToolError(found)) return found;

      const { facts, spreadsheet, tables, severalCities, revenue } = found;
      if (!facts?.lines) {
        return {
          content: [{ type: "text", text: "This company has no spreadsheet data, so there is nothing to compare." }],
          structuredContent: { question, sameRows: 0, differences: [], anomalies: [] },
        };
      }

      const { differences, sameRows } = findDifferences(spreadsheet, tables);
      const missing = Math.round(((revenue[0]?.total ?? 0) - facts.readable_revenue) * 100) / 100;
      const anomalies: { kind: "lists in cells" | "update" | "insert" | "delete"; finding: string }[] = [
        {
          kind: "lists in cells",
          finding: `${facts.list_rows} of ${facts.lines} rows hold several services in one cell. They can't be added up, so the spreadsheet misses ${missing} NOK.`,
        },
        {
          kind: "update",
          finding:
            `Details of ${facts.clients} clients are written on ${facts.lines} rows, so a change can miss some copies. ` +
            (severalCities.length
              ? `Clients with more than one city: ${severalCities.map((c) => `${c.customer} (${c.cities})`).join(", ")}. The tables keep the city from the newest order.`
              : "No client has more than one city today."),
        },
        { kind: "insert", finding: "A service or client can't be added before its first order, because every row needs an order." },
        {
          kind: "delete",
          finding: `${facts.one_order_clients} client(s) have only one order. Deleting it would also delete everything known about them.`,
        },
      ];
      const text = [
        `${question}: ${sameRows} row(s) agree and ${differences.length} differ. The tables are correct.`,
        ...differences.map(
          (d) =>
            `- ${d.key}\n  spreadsheet: ${d.spreadsheet ? rowAsText(d.spreadsheet) : "no such row"}\n  tables: ${d.tables ? rowAsText(d.tables) : "no such row"}`,
        ),
        "What the spreadsheet design causes:",
        ...anomalies.map((a) => `- ${a.kind}: ${a.finding}`),
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { question, sameRows, differences, anomalies } };
    },
  );
}
