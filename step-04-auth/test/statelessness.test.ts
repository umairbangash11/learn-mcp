import { describe, expect, it } from "vitest";
import { callToolOk } from "./mcp";

describe("a stateless server", () => {
  it("keeps 20 concurrent create_note calls apart, and every note can be read back", async () => {
    const clients = Array.from({ length: 20 }, (_, i) => `Client ${i + 1}`);

    // Fire all 20 at once so they overlap inside the same Worker isolate.
    const created = await Promise.all(
      clients.map((client) => callToolOk("create_note", { client, kind: "invoice", text: `Invoice for ${client}.` })),
    );

    const ids = created.map((result) => result.structuredContent?.id);
    expect(new Set(ids).size).toBe(20);

    // Each note is read back in a separate request, so it can only come from KV, not memory.
    for (const [i, id] of ids.entries()) {
      const read = await callToolOk("get_note", { id });
      expect(read.isError).toBeFalsy();
      expect(read.structuredContent).toMatchObject({ id, client: clients[i], text: `Invoice for ${clients[i]}.` });
    }
  });
});
