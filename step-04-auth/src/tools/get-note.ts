import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { noteIdSchema, noteSchema, type NotesStore } from "../notes/store";
import { isToolError, noteNotFound, storageUnavailable, withStorage } from "./errors";

const inputSchema = z.object({ id: noteIdSchema });

/** Registers `get_note`: one note's full text, by ID. */
export function registerGetNote(server: McpServer, store: NotesStore, caller: Caller): void {
  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Read one account note in full: its customer account, kind of contact, date and complete text. Use this when you have a note's ID and need everything it says. If you don't have the ID, use list_notes to find it.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await withStorage("get_note", caller, storageUnavailable("read the note"), () => store.get(id));
      if (isToolError(note)) return note;
      // A recoverable error: it says what went wrong and what to try next.
      if (!note) return noteNotFound(id);

      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id}: ${note.account} (${note.kind}, ${note.createdAt})\n${note.text}`,
          },
        ],
        structuredContent: note,
      };
    },
  );
}
