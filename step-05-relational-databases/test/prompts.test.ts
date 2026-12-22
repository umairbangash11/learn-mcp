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
  it("is listed with one optional 'client' argument", async () => {
    const reply = await rpc<PromptList>("prompts/list");
    const prompt = reply.result?.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.title).toBe("Summarize my client notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "client", required: false })]);
  });

  it("asks for every client, using the notes tools and resources, when no client is given", async () => {
    const reply = await rpc<PromptResult>("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(reply.error).toBeUndefined();
    const text = reply.result?.messages[0]?.content.text ?? "";
    expect(reply.result?.messages[0]?.role).toBe("user");
    expect(text).toContain("every client");
    for (const word of ["list_notes", "get_note", "note://", "nextCursor"]) expect(text).toContain(word);
  });

  it("narrows to one client when 'client' is given", async () => {
    const reply = await rpc<PromptResult>("prompts/get", {
      name: "summarize_notes",
      arguments: { client: "  Nordlys Bakeri AS  " },
    });
    expect(reply.result?.description).toBe("Summary of the notes about Nordlys Bakeri AS");
    expect(reply.result?.messages[0]?.content.text).toContain('"Nordlys Bakeri AS"');
  });

  it("rejects a client that is too long", async () => {
    const reply = await rpc<PromptResult>("prompts/get", {
      name: "summarize_notes",
      arguments: { client: "x".repeat(121) },
    });
    expect(reply.result).toBeUndefined();
    expect(reply.error?.message).toContain("at most 120 characters");
  });
});
