import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { ROLE_LABELS, type StaffPage } from "../auth/offices";
import { forbidden, isToolError, storageUnavailable, withStorage } from "./errors";

const inputSchema = z.object({
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50: to see more, page through with nextOffset.")
    .default(50)
    .describe("How many people to return. Between 1 and 50; defaults to 50."),
  offset: z
    .number({ error: "offset must be a whole number, 0 or more." })
    .int("offset must be a whole number, 0 or more.")
    .min(0, "offset must be 0 or more.")
    .default(0)
    .describe("Leave this out for the first page. To get the next page, pass the nextOffset from the previous result."),
});

const outputSchema = z.object({
  members: z
    .array(
      z.object({
        name: z.string().describe("The person's name."),
        email: z.string().describe("The email address they sign in with."),
        role: z.enum([ROLE_LABELS.admin, ROLE_LABELS.member]).describe("Their role in the office."),
      }),
    )
    .describe("The office's staff, longest-standing first."),
  nextOffset: z
    .number()
    .nullable()
    .describe("Pass this as offset to get the next page. null when there are no more people."),
});

/**
 * Registers `list_company_members`: partners only. The tool is listed for
 * everyone, because hiding a name protects nothing: what protects the staff
 * list is the role check below, which runs on every call.
 *
 * `listStaff` reads the caller's own office, so there is no office argument to
 * tamper with.
 */
export function registerListCompanyMembers(
  server: McpServer,
  caller: Caller,
  listStaff: (limit: number, offset: number) => Promise<StaffPage>,
): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List office staff",
      description:
        "List the people in the user's accounting office, with each person's name, email and role (partner or bookkeeper). Only partners may use this; it returns a 403 error for bookkeepers. Use it when a partner asks who works in, or has access to, their office. It does not list the office's clients.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, offset }) => {
      if (caller.role !== "admin") {
        return forbidden(
          "only partners can see the office's staff list, and this user is a bookkeeper. Don't retry; tell the user to ask a partner in their office",
        );
      }
      const page = await withStorage(
        "list_company_members",
        caller,
        "Couldn't list the staff because the office database didn't respond. Try again in a moment.",
        () => listStaff(limit, offset),
      );
      if (isToolError(page)) return page;

      const lines = page.members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      const summary =
        lines.length > 0
          ? `${lines.length} person(s) in this office:\n${lines.join("\n")}`
          : "No more people: that was the end of the list.";
      const more =
        page.nextOffset === null
          ? ""
          : `\nThere are more people: call list_company_members again with offset ${page.nextOffset}.`;
      return {
        content: [{ type: "text", text: summary + more }],
        structuredContent: { ...page },
      };
    },
  );
}
