import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { callToolOk, rpc, type ToolResult } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";

/*
 * Kari is the partner of one office and Ola its bookkeeper. Ola also has the
 * personal office created when he signed up. Per is in another office.
 */
let kari: string;
let ola: string;
let olaPersonal: string;
let per: string;
let office: string;

beforeAll(async () => {
  kari = await connectAs("Kari Partner", "kari@example.com");
  olaPersonal = await connectAs("Ola Bokholder", "ola@example.com");
  per = await connectAs("Per Annen", "per@example.com");
  office = claimsOf(kari)[ORG_CLAIM] as string;
  // auth.test.ts covers joining through an invite link; here the row is enough.
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind("ola-in-office", office, claimsOf(olaPersonal).sub, new Date(Date.now() + 1000).toISOString())
    .run();
  ola = await signedLike(olaPersonal, { [ORG_CLAIM]: office });
});

async function addNote(token: string, text: string): Promise<string> {
  const result = await callToolOk("create_note", { client: "Nordlys Bakeri AS", kind: "invoice", text }, token);
  return result.structuredContent?.id as string;
}

function noteIds(result: ToolResult): string[] {
  return (result.structuredContent?.notes as { id: string }[]).map((n) => n.id);
}

describe("notes belong to one user in one office", () => {
  it("stores each note under the office and user", async () => {
    const id = await addNote(ola, "Invoice 1042 is missing the VAT number.");
    expect(await env.NOTES.get(`org:${office}:user:${claimsOf(ola).sub}:note:${id}`)).toContain("Invoice 1042");
  });

  it("hides a note from everyone else, even with its ID", async () => {
    const id = await addNote(ola, "Only Ola may see this.");
    // The partner of the same office, a stranger, and Ola working in the other office.
    for (const [who, token] of Object.entries({ kari, per, olaPersonal })) {
      expect((await callToolOk("get_note", { id }, token)).isError, who).toBe(true);
      expect((await callToolOk("delete_note", { id }, token)).isError, who).toBe(true);
      expect(noteIds(await callToolOk("list_notes", {}, token)), who).not.toContain(id);

      const read = await rpc("resources/read", { uri: `note://${id}` }, token);
      expect(read.error?.code, who).toBe(-32602);
      const listed = await rpc<{ resources: { name: string }[] }>("resources/list", {}, token);
      expect(listed.result?.resources.map((r) => r.name), who).not.toContain(id);
    }
    // Nobody's attempt deleted it: the owner still has it.
    expect((await callToolOk("get_note", { id }, ola)).structuredContent).toMatchObject({ id });
  });

  it("gives nothing away when someone passes another user's cursor", async () => {
    for (const n of [1, 2, 3]) await addNote(ola, `Private ${n}`);
    const { nextCursor } = (await callToolOk("list_notes", { limit: 1 }, ola)).structuredContent ?? {};
    expect(nextCursor).toEqual(expect.any(String));
    const result = await callToolOk("list_notes", { cursor: nextCursor }, per);
    expect(JSON.stringify(result)).not.toContain("Private");
  });
});

describe("list_company_members", () => {
  it("shows a partner the staff of their own office only, a page at a time", async () => {
    const all = await callToolOk("list_company_members", {}, kari);
    expect(all.structuredContent).toEqual({
      members: [
        { name: "Kari Partner", email: "kari@example.com", role: "partner" },
        { name: "Ola Bokholder", email: "ola@example.com", role: "bookkeeper" },
      ],
      nextOffset: null,
    });

    const first = await callToolOk("list_company_members", { limit: 1 }, kari);
    expect(first.structuredContent).toMatchObject({ members: [{ name: "Kari Partner" }], nextOffset: 1 });
    const second = await callToolOk("list_company_members", { limit: 1, offset: 1 }, kari);
    expect(second.structuredContent).toMatchObject({ members: [{ name: "Ola Bokholder" }], nextOffset: null });
  });

  it("answers a bookkeeper with a 403 error and no names", async () => {
    const result = await callToolOk("list_company_members", {}, ola);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^403 Forbidden: only partners/);
    expect(JSON.stringify(result)).not.toContain("@example.com");
  });

  it("stops working as soon as a partner is demoted", async () => {
    const setRole = (role: string) =>
      env.DB.prepare("update member set role = ? where organizationId = ? and userId = ?")
        .bind(role, office, claimsOf(kari).sub)
        .run();
    await setRole("member");
    expect((await callToolOk("list_company_members", {}, kari)).isError).toBe(true);
    await setRole("admin");
    expect((await callToolOk("list_company_members", {}, kari)).isError).toBeFalsy();
  });
});
