import { describe, expect, it } from "vitest";
import { callToolOk } from "./mcp";

describe("a stateless server", () => {
  it("keeps 20 concurrent create_note calls apart, and every note can be read back", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Fire all 20 at once so they overlap inside the same Worker isolate.
    const created = await Promise.all(
      accounts.map((account) => callToolOk("create_note", { account, kind: "call", text: `Called ${account}.` })),
    );

    const ids = created.map((result) => result.structuredContent?.id);
    expect(new Set(ids).size).toBe(20);

    // Each note is read back in a separate request, so it can only come from KV, not memory.
    for (const [i, id] of ids.entries()) {
      const read = await callToolOk("get_note", { id });
      expect(read.isError).toBeFalsy();
      expect(read.structuredContent).toMatchObject({ id, account: accounts[i], text: `Called ${accounts[i]}.` });
    }
  });
});
