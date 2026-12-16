import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { NotesStore } from "../src/notes/store";
import { registerCreateNote } from "../src/tools/create-note";
import { registerDeleteNote } from "../src/tools/delete-note";

/*
 * Why this test doesn't hold a real subscriptions/listen stream open: in the
 * Vitest Workers runtime, one request can't write to a stream another request
 * opened ("Cannot perform I/O on behalf of a different request"), so the
 * notification can't cross from the create_note request to the listen stream
 * here. Under `npm run dev` it does arrive: NOTES.md has the two curl commands
 * that show it. So this test checks the part that is ours: create_note and
 * delete_note call the notifier exactly when the list of notes changed.
 */

const CALLER = { userId: "user-1", orgId: "office-1", role: "member" } as const;

type ToolCallback = (args: Record<string, unknown>, ctx: never) => Promise<{ isError?: boolean; structuredContent?: { id?: string } }>;

/** Captures a tool's callback without a transport, by standing in for McpServer. */
function captureTool(register: (server: McpServer) => void): ToolCallback {
  let callback: ToolCallback | undefined;
  const fakeServer = {
    registerTool: (_name: string, _config: unknown, cb: ToolCallback) => {
      callback = cb;
    },
  } as unknown as McpServer;
  register(fakeServer);
  if (!callback) throw new Error("The tool didn't register");
  return callback;
}

describe("list-changed notifications", () => {
  it("are sent after a note is created, and after it is deleted", async () => {
    const store = new NotesStore(env.NOTES, CALLER);
    const notesChanged = vi.fn();
    const createNote = captureTool((server) => registerCreateNote(server, store, CALLER, notesChanged));
    const deleteNote = captureTool((server) => registerDeleteNote(server, store, CALLER, notesChanged));

    const created = await createNote({ client: "Nordlys Bakeri AS", kind: "invoice", text: "Invoice 1042 is paid." }, undefined as never);
    expect(created.isError).toBeFalsy();
    expect(notesChanged).toHaveBeenCalledTimes(1);

    const deleted = await deleteNote({ id: created.structuredContent?.id }, undefined as never);
    expect(deleted.isError).toBeFalsy();
    expect(notesChanged).toHaveBeenCalledTimes(2);
  });

  it("are not sent when nothing changed", async () => {
    const notesChanged = vi.fn();
    const deleteNote = captureTool((server) => registerDeleteNote(server, new NotesStore(env.NOTES, CALLER), CALLER, notesChanged));

    const result = await deleteNote({ id: "note_0000000000000_00000000" }, undefined as never);
    expect(result.isError).toBe(true);
    expect(notesChanged).not.toHaveBeenCalled();
  });
});
