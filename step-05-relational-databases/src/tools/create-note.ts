import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { NOTE_KINDS, noteSchema, type NotesStore } from "../notes/store";
import { noteUri } from "../resources/notes";
import { isToolError, storageUnavailable, withStorage } from "./errors";

// Each message says what a valid value looks like, so a rejected call can be fixed in one retry.
const inputSchema = z.object({
  client: z
    .string({ error: "client is required: the client's name, for example 'Nordlys Bakeri AS'." })
    .trim()
    .min(1, "client can't be empty: give the client's name, for example 'Nordlys Bakeri AS'.")
    .max(120, "client can be at most 120 characters: use the client's name only.")
    .describe("The client of the accounting office the note is about, for example 'Nordlys Bakeri AS'."),
  kind: z
    .enum(NOTE_KINDS, { error: `kind must be one of: ${NOTE_KINDS.join(", ")}. Use 'other' if none fits.` })
    .describe(
      "What the note is about: invoice, bank_receipt (a receipt or payment from the bank) or reconciliation (matching the books to the bank statement). Use 'other' if it's none of these.",
    ),
  text: z
    .string({ error: "text is required: the note itself, in the user's words." })
    .trim()
    .min(1, "text can't be empty: write what happened, for example 'Invoice 1042 is missing the VAT number.'")
    .max(2000, "text can be at most 2,000 characters: shorten it, or save it as two notes.")
    .describe(
      "The note itself, in the user's words, for example 'Invoice 1042 is missing the VAT number.' Up to 2,000 characters.",
    ),
});

/**
 * Registers `create_note`: the only tool that adds data. `onNotesChanged`
 * tells subscribed clients that the list of note resources has changed.
 */
export function registerCreateNote(
  server: McpServer,
  store: NotesStore,
  caller: Caller,
  onNotesChanged: () => void,
): void {
  server.registerTool(
    "create_note",
    {
      title: "Add a client note",
      description:
        "Save a new private note about one of the accounting office's clients (an invoice, a bank receipt, a reconciliation or something else) and return it with its new ID. Use this when the user asks to log, record or note down something about a client. It always adds a new note; it never changes an existing one.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Each call adds another note, so calling it twice is not the same as once.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ client, kind, text }) => {
      const note = await withStorage(
        "create_note",
        caller,
        // Not idempotent: a save that timed out may still have happened, so check before retrying.
        storageUnavailable("save the note", "It may or may not have been saved: check with list_notes before trying again, so it isn't saved twice."),
        () => store.create({ client, kind, text }),
      );
      if (isToolError(note)) return note;
      // Only after the save succeeded: a failed save changed nothing.
      onNotesChanged();

      return {
        content: [
          // Include the ID, so the model can refer to the note it just made.
          { type: "text", text: `Saved note ${note.id} for ${note.client} (${note.kind}).` },
          // And a link to the same note as a resource, so a client can show or attach it.
          { type: "resource_link", uri: noteUri(note.id), name: note.id, mimeType: "text/markdown" },
        ],
        structuredContent: note,
      };
    },
  );
}
