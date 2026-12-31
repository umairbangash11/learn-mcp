import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { everyToolKeepsOfficesApart } from "./every-tool";
import { callToolOk } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";

// As in production: the connector role, with row-level security.
everyToolKeepsOfficesApart("the connector role");

describe("list_company_members", () => {
  let kari: string;
  let ola: string;
  let office: string;
  beforeAll(async () => {
    kari = await connectAs("Kari Partner", "kari@staff.example.com");
    const olaPersonal = await connectAs("Ola Bokholder", "ola@staff.example.com");
    office = claimsOf(kari)[ORG_CLAIM] as string;
    await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
      .bind("ola-on-staff", office, claimsOf(olaPersonal).sub, new Date(Date.now() + 1000).toISOString())
      .run();
    ola = await signedLike(olaPersonal, { [ORG_CLAIM]: office });
  });

  it("shows a partner the staff of their own office only, a page at a time", async () => {
    const all = await callToolOk("list_company_members", {}, kari);
    expect(all.structuredContent).toEqual({
      members: [
        { name: "Kari Partner", email: "kari@staff.example.com", role: "partner" },
        { name: "Ola Bokholder", email: "ola@staff.example.com", role: "bookkeeper" },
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
    expect(JSON.stringify(result)).not.toContain("example.com");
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
