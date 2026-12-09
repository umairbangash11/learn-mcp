import { describe, expect, it, vi } from "vitest";
import { isToolError, storageUnavailable, withStorage } from "../src/tools/errors";

describe("withStorage", () => {
  it("passes the result through when storage works", async () => {
    const result = await withStorage("get_note", "unused", async () => ({ id: "x" }));
    expect(result).toEqual({ id: "x" });
  });

  it("turns a storage failure into a tool error instead of throwing", async () => {
    // Silence the expected log line, and check it was written.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await withStorage("create_note", storageUnavailable("save the note"), async () => {
      throw new Error("KV put failed: 429 Too Many Requests");
    });

    expect(isToolError(result)).toBe(true);
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: "Couldn't save the note because the notes storage didn't respond. Try again in a moment." }],
    });
    // The real error goes to the log for the developer, never to the model.
    expect(JSON.stringify(result)).not.toContain("429");
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
