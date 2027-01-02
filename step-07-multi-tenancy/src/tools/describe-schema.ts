import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../tenant/router";
import { readSchema } from "../sales/schema";
import { databaseUnavailable, isToolError, withStorage } from "./errors";

const inputSchema = z.object({});

const outputSchema = z.object({
  tables: z.array(
    z.object({
      name: z.string().describe("The table's name."),
      purpose: z.string().describe("What the table is for."),
      rows: z.number().describe("How many rows the user's company has in it."),
      columns: z.array(
        z.object({
          name: z.string(),
          type: z.string().describe("The Postgres type."),
          required: z.boolean().describe("true when the column can't be empty."),
          note: z.string().nullable().describe("Extra explanation, if there is any."),
        }),
      ),
      rules: z.array(z.string()).describe("Primary key, foreign keys (links to other tables), unique and check rules."),
    }),
  ),
});

/** Registers `describe_schema`: the design of the tables, never the data in them. */
export function registerDescribeSchema(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the design of the sales database: each table's purpose, columns, keys and links to other tables, and how many rows the user's company has in it. Use it when the user asks how the data is organised, how tables relate, or why it was designed this way. It returns no sales, clients or prices: use answer_business_question for those. org_id is the company; the server fills it in, so never ask the user for it.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const tables = await withStorage("describe_schema", ctx, databaseUnavailable("read the database design"), () =>
        forTenant(ctx, (query) => readSchema(query, ctx.orgId)),
      );
      if (isToolError(tables)) return tables;

      const text = tables.map(
        (t) =>
          `${t.name} (${t.rows} rows): ${t.purpose}\n  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}\n  rules: ${t.rules.join("; ")}`,
      );
      return { content: [{ type: "text", text: text.join("\n") }], structuredContent: { tables } };
    },
  );
}
