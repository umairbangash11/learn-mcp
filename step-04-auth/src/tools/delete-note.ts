import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { noteIdSchema, type NotesStore } from "../notes/store";
import { isToolError, noteNotFound, storageUnavailable, withStorage } from "./errors";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
  id: noteIdSchema,
  deleted: z.literal(true).describe("Always true: the note is gone."),
});

/**
 * Registers `delete_note`: the one destructive tool, so hosts can ask the user
 * first. `onNotesChanged` tells subscribed clients the resource list changed.
 */
export function registerDeleteNote(
  server: McpServer,
  store: NotesStore,
  caller: Caller,
  onNotesChanged: () => void,
): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a client note",
      description:
        "Permanently delete one of the user's own client notes by its ID. It can't be undone. Use this only when the user asks to delete or remove a specific note; use list_notes first if you need to find its ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // Tells Claude and ChatGPT to ask the user before running it.
        destructiveHint: true,
        // Deleting the same note twice leaves the same result: no note.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const deleted = await withStorage(
        "delete_note",
        caller,
        // Deleting is idempotent, so a retry is always safe.
        storageUnavailable("delete the note", "It may or may not be deleted. Calling delete_note again with the same ID is safe."),
        () => store.delete(id),
      );
      if (isToolError(deleted)) return deleted;
      if (!deleted) return noteNotFound(id, ", so nothing was deleted");
      // Only when a note was really removed: nothing changed otherwise.
      onNotesChanged();

      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );
}
