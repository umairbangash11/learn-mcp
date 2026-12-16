import { describe, expect, it } from "vitest";
import { callToolOk, rpc, send } from "./mcp";

interface ListedResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

interface ReadResult {
  contents: { uri: string; mimeType?: string; text?: string }[];
}

async function createNote(client: string, text: string): Promise<string> {
  const created = await callToolOk("create_note", { client, kind: "invoice", text });
  return created.structuredContent?.id as string;
}

describe("notes as resources", () => {
  it("offers the note://{id} template", async () => {
    const reply = await rpc<{ resourceTemplates: { uriTemplate: string; name: string }[] }>("resources/templates/list");
    expect(reply.result?.resourceTemplates).toContainEqual(expect.objectContaining({ uriTemplate: "note://{id}", name: "note" }));
  });

  it("lists each note as a resource, with a title a person can scan", async () => {
    const id = await createNote("Nordlys Bakeri AS", "Invoice 1042 is missing the VAT number.");
    const reply = await rpc<{ resources: ListedResource[] }>("resources/list");
    expect(reply.result?.resources).toContainEqual(
      expect.objectContaining({
        uri: `note://${id}`,
        name: id,
        title: expect.stringContaining("Nordlys Bakeri AS: invoice"),
        description: "Invoice 1042 is missing the VAT number.",
        mimeType: "text/markdown",
      }),
    );
  });

  it("returns the note's full text from resources/read", async () => {
    const id = await createNote("Fjellvann Transport AS", "Two payments in November have no receipt; ask them next week.");
    const reply = await rpc<ReadResult>("resources/read", { uri: `note://${id}` });
    expect(reply.error).toBeUndefined();
    const [content] = reply.result?.contents ?? [];
    expect(content?.uri).toBe(`note://${id}`);
    expect(content?.text).toContain("# Fjellvann Transport AS");
    expect(content?.text).toContain("Two payments in November have no receipt");
  });

  it("links create_note's result to the new note's resource", async () => {
    const created = await callToolOk("create_note", { client: "Solsikke Blomster AS", kind: "reconciliation", text: "November matches the bank." });
    const id = created.structuredContent?.id as string;
    expect(created.content).toContainEqual(expect.objectContaining({ type: "resource_link", uri: `note://${id}` }));
  });

  it("answers resource-not-found for a deleted note or a made-up URI", async () => {
    const id = await createNote("Solsikke Blomster AS", "Short-lived note.");
    await callToolOk("delete_note", { id });
    for (const uri of [`note://${id}`, "note://not-a-note"]) {
      const reply = await rpc("resources/read", { uri });
      expect(reply.result, uri).toBeUndefined();
      // The SDK's ResourceNotFoundError: -32602 (invalid params), with the URI in `data`.
      expect(reply.error?.code, uri).toBe(-32602);
      expect(reply.error?.data, uri).toEqual({ uri });
      expect(reply.error?.message, uri).toMatch(/no note at|isn't a note URI/);
    }
  });
});
