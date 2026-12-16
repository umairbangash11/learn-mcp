import { z } from "zod";
import type { Caller } from "../auth/caller";

/**
 * Notes live in Workers KV, never in the Worker's memory. Cloudflare runs many
 * copies of this Worker in many places, and any copy can be stopped at any
 * moment, so memory is lost between calls and never shared between copies.
 * Every copy reads the same KV namespace.
 *
 * Every key starts with the caller's office and user ID
 * (`org:<orgId>:user:<userId>:note:<noteId>`), so each person has their own
 * notes in each office. Someone else's note isn't refused; it can't be reached.
 */

/** The kinds of bookkeeping note. An enum stops the model inventing new ones. */
export const NOTE_KINDS = ["invoice", "bank_receipt", "reconciliation", "other"] as const;

/**
 * Note IDs look like `note_8264821975328_3fa9c2d1`. The middle number is a
 * timestamp counted down from a fixed maximum, so KV, which lists keys in
 * alphabetical order, lists the newest note first. The end is random, so two
 * notes created in the same millisecond still get different IDs.
 */
export const NOTE_ID_PATTERN = /^note_\d{13}_[0-9a-f]{8}$/;
const MAX_TIMESTAMP = 9_999_999_999_999;

// Schema messages are what the model reads when a call is rejected, so each
// one says what a valid value looks like and where to get one.
export const noteIdSchema = z
  .string({ error: "id is required: pass a note ID from list_notes or create_note." })
  .regex(
    NOTE_ID_PATTERN,
    "That isn't a note ID. A note ID looks like note_8264821975328_3fa9c2d1; use list_notes to find the right one.",
  )
  .describe("The note's ID, exactly as list_notes or create_note returned it.");

/** One schema for a stored note: the type, the check when reading KV, and the tools' output. */
export const noteSchema = z.object({
  id: noteIdSchema,
  client: z.string().describe("The client of the accounting office the note is about."),
  kind: z.enum(NOTE_KINDS).describe("What the note is about."),
  text: z.string().describe("The note itself, as the user wrote it."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 (UTC)."),
});
export type Note = z.infer<typeof noteSchema>;

/** A short summary stored as KV metadata, so list_notes needs one KV call, not one per note. */
export const noteSummarySchema = noteSchema.pick({ id: true, client: true, kind: true, createdAt: true }).extend({
  preview: z.string().describe("The first 80 characters of the note."),
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;
type SummaryMetadata = Omit<NoteSummary, "id">;

const PREVIEW_LENGTH = 80;

function newNoteId(now: Date): string {
  const countdown = (MAX_TIMESTAMP - now.getTime()).toString().padStart(13, "0");
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `note_${countdown}_${random}`;
}

function previewOf(text: string): string {
  return text.length <= PREVIEW_LENGTH ? text : `${text.slice(0, PREVIEW_LENGTH - 1)}…`;
}

/**
 * One caller's notes. All KV access for notes goes through here, so a tool
 * never builds a key, and can't reach past the caller this was made for.
 */
export class NotesStore {
  private readonly prefix: string;

  constructor(
    private readonly kv: KVNamespace,
    { orgId, userId }: Caller,
  ) {
    this.prefix = `org:${orgId}:user:${userId}:note:`;
  }

  private keyFor(id: string): string {
    return `${this.prefix}${id}`;
  }

  async create(input: { client: string; kind: Note["kind"]; text: string }): Promise<Note> {
    const now = new Date();
    const note: Note = { id: newNoteId(now), ...input, createdAt: now.toISOString() };
    const metadata: SummaryMetadata = {
      client: note.client,
      kind: note.kind,
      createdAt: note.createdAt,
      preview: previewOf(note.text),
    };
    await this.kv.put(this.keyFor(note.id), JSON.stringify(note), { metadata });
    return note;
  }

  /** Returns null when the note doesn't exist, or when what's stored isn't a valid note. */
  async get(id: string): Promise<Note | null> {
    const raw = await this.kv.get(this.keyFor(id), "json");
    const parsed = noteSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  /** Newest first. `cursor` comes from the previous page; it's KV's own opaque cursor. */
  async list(limit: number, cursor?: string): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
    const page = await this.kv.list<SummaryMetadata>({ prefix: this.prefix, limit, cursor });
    const notes: NoteSummary[] = [];
    for (const key of page.keys) {
      // The cursor comes from the model, so don't rely on KV alone to keep a
      // tampered one inside this caller's prefix.
      if (!key.name.startsWith(this.prefix)) continue;
      // Skip anything whose metadata doesn't match, rather than return junk to the model.
      const parsed = noteSummarySchema.safeParse({ id: key.name.slice(this.prefix.length), ...key.metadata });
      if (parsed.success) notes.push(parsed.data);
    }
    return { notes, nextCursor: page.list_complete ? null : page.cursor };
  }

  /** Returns false when there was no such note. */
  async delete(id: string): Promise<boolean> {
    const key = this.keyFor(id);
    // KV's delete succeeds whether or not the key exists, so check first to tell the model which it was.
    if ((await this.kv.get(key)) === null) return false;
    await this.kv.delete(key);
    return true;
  }
}
