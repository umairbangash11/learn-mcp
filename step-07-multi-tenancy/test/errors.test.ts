import { describe, expect, it, vi } from "vitest";
import { isToolError, databaseUnavailable, withStorage } from "../src/tools/errors";

const CALLER = { userId: "user-1", orgId: "office-1", role: "member", route: { tier: "shared", binding: "HYPERDRIVE" }, requestId: "request-1" } as const;

describe("withStorage", () => {
  it("passes the result through when storage works", async () => {
    const result = await withStorage("describe_schema", CALLER, "unused", async () => ({ id: "x" }));
    expect(result).toEqual({ id: "x" });
  });

  it("turns a storage failure into a tool error instead of throwing", async () => {
    // Silence the expected log line, and check it was written.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await withStorage("describe_schema", CALLER, databaseUnavailable("answer the question"), async () => {
      throw new Error("Database connection failed (ECONNREFUSED)");
    });

    expect(isToolError(result)).toBe(true);
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: "Couldn't answer the question because the sales database didn't respond. Try again in a moment." }],
    });
    // The real error goes to the log for the developer, never to the model.
    expect(JSON.stringify(result)).not.toContain("ECONNREFUSED");
    expect(log).toHaveBeenCalledOnce();
    // The log says whose call failed, and which request it was.
    expect(log.mock.calls[0]).toContainEqual({ orgId: "office-1", userId: "user-1", tier: "shared", requestId: "request-1" });
    log.mockRestore();
  });
});
