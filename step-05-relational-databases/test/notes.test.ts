import { describe, expect, it } from "vitest";
import { callTool, callToolOk } from "./mcp";

const MISSING_ID = "note_0000000000000_00000000";

describe("the notes tools", () => {
  it("create, list, get and delete a note", async () => {
    const created = await callToolOk("create_note", {
      client: "  Nordlys Bakeri AS  ",
      kind: "invoice",
      text: "Invoice 1042 is missing the VAT number.",
    });
    expect(created.isError).toBeFalsy();
    const note = created.structuredContent as { id: string; client: string };
    expect(note.client).toBe("Nordlys Bakeri AS"); // the schema trims input
    expect(created.content[0]?.text).toContain(note.id);

    const listed = await callToolOk("list_notes", {});
    const summaries = listed.structuredContent?.notes as { id: string; preview: string }[];
    expect(summaries.find((s) => s.id === note.id)?.preview).toBe("Invoice 1042 is missing the VAT number.");

    const read = await callToolOk("get_note", { id: note.id });
    expect(read.structuredContent).toMatchObject({ id: note.id, kind: "invoice" });

    const deleted = await callToolOk("delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ id: note.id, deleted: true });

    const gone = await callToolOk("get_note", { id: note.id });
    expect(gone.isError).toBe(true);
  });

  it("lists the newest note first and pages with a cursor", async () => {
    for (const n of [1, 2, 3]) {
      await callToolOk("create_note", { client: "Fjellvann Transport AS", kind: "bank_receipt", text: `Receipt ${n}` });
      // A millisecond apart, so the IDs sort by time.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    const first = await callToolOk("list_notes", { limit: 2 });
    const firstNotes = first.structuredContent?.notes as { preview: string }[];
    expect(firstNotes.map((n) => n.preview)).toEqual(["Receipt 3", "Receipt 2"]);
    expect(first.structuredContent?.nextCursor).toEqual(expect.any(String));

    const second = await callToolOk("list_notes", { limit: 2, cursor: first.structuredContent?.nextCursor });
    const secondNotes = second.structuredContent?.notes as { preview: string }[];
    expect(secondNotes[0]?.preview).toBe("Receipt 1");
  });

  it("returns a recoverable error for a note that doesn't exist", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const result = await callToolOk(tool, { id: MISSING_ID });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("list_notes");
    }
  });

  it("rejects bad input with a tool error that says how to fix it", async () => {
    // [tool, arguments, words the message must contain so the model can retry correctly]
    const badCalls: [string, Record<string, unknown>, string][] = [
      ["get_note", { id: "123" }, "use list_notes"],
      ["get_note", {}, "id is required"],
      ["delete_note", { id: "Nordlys Bakeri AS" }, "use list_notes"],
      ["create_note", { client: "Nordlys Bakeri AS", kind: "faktura", text: "Unknown kind." }, "invoice, bank_receipt, reconciliation, other"],
      ["create_note", { client: "   ", kind: "invoice", text: "No client." }, "client can't be empty"],
      ["create_note", { kind: "invoice", text: "No client." }, "client is required"],
      ["create_note", { client: "Nordlys Bakeri AS", kind: "invoice", text: "x".repeat(2001) }, "save it as two notes"],
      ["list_notes", { limit: 51 }, "page through with nextCursor"],
      ["list_notes", { limit: 2.5 }, "whole number"],
    ];
    for (const [tool, args, hint] of badCalls) {
      const reply = await callTool(tool, args);
      const label = `${tool} ${JSON.stringify(args)}`;
      // A tool error (the model sees it and can retry), not a protocol error or a crash.
      expect(reply.error, label).toBeUndefined();
      expect(reply.result?.isError, label).toBe(true);
      expect(reply.result?.content[0]?.text, label).toContain(hint);
    }
  });

  it("says the list has ended, not that there are no notes, on an empty later page", async () => {
    await callToolOk("create_note", { client: "Solsikke Blomster AS", kind: "reconciliation", text: "November matches the bank." });
    // The local KV simulator returns an empty page for an unknown cursor;
    // real KV may reject it instead, which list_notes reports as a bad cursor.
    const result = await callToolOk("list_notes", { cursor: "end-of-list" });
    if (result.isError) expect(result.content[0]?.text).toContain("without cursor");
    else expect(result.content[0]?.text).toContain("end of the list");
  });
});
