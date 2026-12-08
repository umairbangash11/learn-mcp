/**
 * ⚠️ A DELIBERATELY BAD version of create_note, kept only for comparison
 * (see TOOL-DESIGN.md). It is NOT registered on the server: src/index.ts never
 * imports it. Every choice here is a mistake on purpose; don't copy it.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { NotesStore } from "../notes/store";

// Mistake: one loose field the model has to guess the shape of. `z.any()` is
// deliberate here, to show what an unchecked input lets through.
const inputSchema = z.object({
  data: z.any(),
  type: z.string().optional(),
});

export function registerBadCreateNote(server: McpServer, store: NotesStore): void {
  server.registerTool(
    // Mistake: a vague name that matches almost any request ("add" what?).
    "add",
    {
      // Mistake: no title, no description, no output schema, no annotations.
      inputSchema,
    },
    async ({ data, type }) => {
      // Mistake: guess the input's shape and throw an opaque error when the guess fails.
      if (typeof data !== "object" || data === null) throw new Error("bad input");
      const fields = data as Record<string, unknown>;
      await store.create({
        account: String(fields.customer ?? fields.account ?? "unknown"),
        kind: type === "call" || type === "meeting" || type === "email" || type === "visit" ? type : "other",
        text: String(fields.text ?? fields.note ?? ""),
      });
      // Mistake: "ok" with no ID, so the model can't refer to what it made.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
