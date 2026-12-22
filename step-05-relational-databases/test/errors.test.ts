import { describe, expect, it, vi } from "vitest";
import { isToolError, storageUnavailable, withStorage } from "../src/tools/errors";

const CALLER = { userId: "user-1", orgId: "office-1", role: "member" } as const;

describe("withStorage", () => {
  it("passes the result through when storage works", async () => {
    const result = await withStorage("get_note", CALLER, "unused", async () => ({ id: "x" }));
    expect(result).toEqual({ id: "x" });
  });

  it("turns a storage failure into a tool error instead of throwing", async () => {
    // Silence the expected log line, and check it was written.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await withStorage("create_note", CALLER, storageUnavailable("save the note"), async () => {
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
    // The log says whose call failed.
    expect(log.mock.calls[0]).toContainEqual({ orgId: "office-1", userId: "user-1" });
    log.mockRestore();
  });
});
