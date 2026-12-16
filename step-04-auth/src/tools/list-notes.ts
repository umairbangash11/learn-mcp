import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { noteSummarySchema, type NotesStore } from "../notes/store";
import { isToolError, storageUnavailable, withStorage } from "./errors";

const inputSchema = z.object({
  limit: z
    .number({ error: "limit must be a whole number from 1 to 50." })
    .int("limit must be a whole number from 1 to 50.")
    .min(1, "limit must be at least 1.")
    .max(50, "limit can be at most 50: to see more, page through with nextCursor.")
    .default(10)
    .describe("How many notes to return, newest first. Between 1 and 50; defaults to 10."),
  cursor: z
    .string()
    .min(1, "cursor can't be empty: leave it out to start from the newest note.")
    .max(2048, "That isn't a cursor from list_notes: leave it out to start from the newest note.")
    .optional()
    .describe("Leave this out for the first page. To get the next page, pass the nextCursor from the previous list_notes result."),
});

const outputSchema = z.object({
  notes: z.array(noteSummarySchema).describe("The notes on this page, newest first, each with a short preview."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to get the next page. null when there are no more notes."),
});

/** Registers `list_notes`: the way to find note IDs. */
export function registerListNotes(server: McpServer, store: NotesStore, caller: Caller): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the sales reps' account notes, newest first, with each note's ID, customer account, kind of contact, date and an 80-character preview. Use this to see recent notes or to find a note's ID. It does not return a note's full text: use get_note with the ID for that.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      // KV rejects a cursor it didn't issue (or one that has expired), so with a
      // cursor the likeliest failure is the cursor, and starting over fixes it.
      const failure = cursor
        ? "That cursor wasn't accepted; it may be mistyped or from an old list. Call list_notes without cursor to start again from the newest note."
        : storageUnavailable("list the notes");
      const page = await withStorage("list_notes", caller, failure, () => store.list(limit, cursor));
      if (isToolError(page)) return page;

      const lines = page.notes.map(
        (n) => `- ${n.id}: ${n.account} (${n.kind}, ${n.createdAt.slice(0, 10)}): ${n.preview}`,
      );
      let summary: string;
      if (page.notes.length > 0) summary = `${page.notes.length} note(s), newest first:\n${lines.join("\n")}`;
      // An empty later page means the list ended, not that there are no notes at all.
      else if (cursor) summary = "No more notes: that was the end of the list.";
      else summary = "There are no notes yet. Use create_note to add one.";
      const more = page.nextCursor ? "\nThere are more notes: call list_notes again with the nextCursor." : "";

      return {
        content: [{ type: "text", text: summary + more }],
        structuredContent: page,
      };
    },
  );
}
