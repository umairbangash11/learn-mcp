import { describe, expect, it } from "vitest";
import { rpc } from "./mcp";

interface PromptList {
  prompts: { name: string; title?: string; arguments?: { name: string; required?: boolean }[] }[];
}

interface PromptResult {
  description?: string;
  messages: { role: string; content: { type: string; text: string } }[];
}

describe("the summarize_notes prompt", () => {
  it("is listed with one optional 'account' argument", async () => {
    const reply = await rpc<PromptList>("prompts/list");
    const prompt = reply.result?.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.title).toBe("Summarize my account notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "account", required: false })]);
  });

  it("asks for every account, using the notes tools and resources, when no account is given", async () => {
    const reply = await rpc<PromptResult>("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(reply.error).toBeUndefined();
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(reply.result?.messages[0]?.role).toBe("user");
    expect(text).toContain("every customer account");
    for (const word of ["list_notes", "get_note", "note://", "nextCursor"]) expect(text).toContain(word);
  });

  it("narrows to one account when 'account' is given", async () => {
    const reply = await rpc<PromptResult>("prompts/get", {
      name: "summarize_notes",
      arguments: { account: "  Karachi Foods  " },
    });
    expect(reply.result?.description).toBe("Summary of the notes about Karachi Foods");
    expect(reply.result?.messages[0]?.content.text).toContain('"Karachi Foods"');
  });

  it("rejects an account that is too long", async () => {
    const reply = await rpc<PromptResult>("prompts/get", {
      name: "summarize_notes",
      arguments: { account: "x".repeat(121) },
    });
    expect(reply.result).toBeUndefined();
    expect(reply.error?.message).toContain("at most 120 characters");
  });
});
