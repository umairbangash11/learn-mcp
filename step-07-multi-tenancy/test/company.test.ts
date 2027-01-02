import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/create-auth";
import { Browser, locationOf } from "./browser";
import { callToolOk, send } from "./mcp";
import { claimsOf, connectAs, signedLike } from "./oauth";
import { asOwner, officeOf } from "./sales";

/*
 * Kari is the partner of one office, and Ola its bookkeeper. Per is the partner of
 * another. Everyone also has the personal office made at sign-up: Kari's and Per's
 * are the offices used here.
 */
let kari: string;
let ola: string;
let olaPersonal: string;
let per: string;

const KEY = (token: string) => `org:${officeOf(token)}:settings`;
const DEFAULTS = { currency: "NOK", fiscal_year_start_month: 1, sales_threshold: null };
const settingsOf = async (token: string) => (await callToolOk("get_company_settings", {}, token)).structuredContent;
const change = (args: Record<string, unknown>, token: string) => callToolOk("update_company_settings", args, token);

/** Puts someone in an office directly, and returns a token for that office. */
async function join(personal: string, office: string, role: "admin" | "member"): Promise<string> {
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), office, claimsOf(personal).sub, role, new Date(Date.now() + 1000).toISOString()).run();
  return signedLike(personal, { [ORG_CLAIM]: office });
}
const verify = (email: string) => env.DB.prepare('update "user" set emailVerified = 1 where email = ?').bind(email).run();
const officesOf = async (email: string) =>
  (await env.DB.prepare("select m.organizationId as id, m.role from member m join user u on u.id = m.userId where u.email = ?")
    .bind(email).all<{ id: string; role: string }>()).results;
/** The path of the link that invite_member returns. */
const pathOf = (result: { structuredContent?: Record<string, unknown> }) => new URL(result.structuredContent?.link as string).pathname;

beforeAll(async () => {
  kari = await connectAs("Kari Partner", "kari@example.com");
  olaPersonal = await connectAs("Ola Bokholder", "ola@example.com");
  per = await connectAs("Per Annen", "per@example.com");
  ola = await join(olaPersonal, officeOf(kari), "member");
});
afterEach(() => vi.restoreAllMocks());

describe("a bookkeeper", () => {
  it("gets a 403 error from every partner tool, and nothing changes", async () => {
    const before = await env.DB.prepare("select (select count(*) from invitation) as i, (select count(*) from member) as m").first();
    for (const [tool, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: "friend@example.com", role: "partner" }],
      ["remove_member", { email: "kari@example.com" }],
      ["list_company_members", {}],
    ] as const) {
      const result = await callToolOk(tool, args, ola);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0]?.text, tool).toMatch(/^403 Forbidden: only partners/);
    }
    expect(await env.DB.prepare("select (select count(*) from invitation) as i, (select count(*) from member) as m").first()).toEqual(before);
    expect(await settingsOf(ola)).toEqual(DEFAULTS);
  });
});

describe("company settings", () => {
  it("show a change at once to a colleague whose server had the old copy, and never in another company", async () => {
    await settingsOf(ola); // now KV has a copy of the old settings
    await settingsOf(per);
    expect(await env.SETTINGS_CACHE.get(KEY(kari), "json")).toEqual(DEFAULTS);

    const saved = await change({ currency: "EUR", sales_threshold: 1234.56 }, kari);
    expect(saved.structuredContent).toEqual({ currency: "EUR", fiscal_year_start_month: 1, sales_threshold: 1234.56 });
    expect(await env.SETTINGS_CACHE.get(KEY(kari))).toBeNull();
    expect(await settingsOf(ola)).toEqual(saved.structuredContent);
    expect(await env.SETTINGS_CACHE.get(KEY(kari), "json")).toEqual(saved.structuredContent);
    expect(await settingsOf(per)).toEqual(DEFAULTS);
  });

  it("keep what wasn't mentioned, and null removes the threshold", async () => {
    await change({ currency: "SEK", fiscal_year_start_month: 7, sales_threshold: 500 }, kari);
    expect((await change({ fiscal_year_start_month: 4 }, kari)).structuredContent).toEqual({ currency: "SEK", fiscal_year_start_month: 4, sales_threshold: 500 });
    expect((await change({ sales_threshold: null }, kari)).structuredContent).toEqual({ currency: "SEK", fiscal_year_start_month: 4, sales_threshold: null });
  });

  it("refuse wrong values, an empty change and a company slipped into the arguments", async () => {
    const before = [await settingsOf(kari), await settingsOf(per)];
    for (const args of [
      {}, { currency: "XXX" }, { fiscal_year_start_month: 13 }, { fiscal_year_start_month: 1.5 }, { sales_threshold: -1 },
      { sales_threshold: 0.001 }, { currency: "USD", org_id: officeOf(per) }, { currency: "USD", orgId: officeOf(per) },
    ]) expect((await change(args, kari)).isError, JSON.stringify(args)).toBe(true);
    expect([await settingsOf(kari), await settingsOf(per)]).toEqual(before);
  });

  it("are filtered by the query too, not only by row-level security", async () => {
    await change({ currency: "GBP" }, kari);
    const real = env.HYPERDRIVE;
    env.HYPERDRIVE = { connectionString: env.TEST_OWNER_URL } as Hyperdrive; // skips every policy
    try {
      await env.SETTINGS_CACHE.delete(KEY(per));
      expect(await settingsOf(per)).toEqual(DEFAULTS);
      await change({ currency: "DKK" }, per);
      await env.SETTINGS_CACHE.delete(KEY(kari));
      expect(await settingsOf(kari)).toMatchObject({ currency: "GBP" });
    } finally {
      env.HYPERDRIVE = real;
    }
  });

  it("still work when KV fails or holds something else", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await change({ currency: "USD" }, kari);
    await env.SETTINGS_CACHE.put(KEY(kari), JSON.stringify({ currency: "gold" }));
    expect(await settingsOf(kari)).toMatchObject({ currency: "USD" });

    const real = env.SETTINGS_CACHE;
    const fail = () => Promise.reject(new Error("KV is down"));
    env.SETTINGS_CACHE = { get: fail, put: fail, delete: fail } as unknown as KVNamespace;
    try {
      expect((await change({ currency: "EUR" }, kari)).isError).toBeFalsy();
      expect(await settingsOf(kari)).toMatchObject({ currency: "EUR" });
    } finally {
      env.SETTINGS_CACHE = real;
      await real.delete(KEY(kari));
    }
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("of a dedicated company are saved only in its own database", async () => {
    const retailer = await connectAs("Large Retailer", "retailer@example.com");
    const org = officeOf(retailer);
    await asOwner((c) => c.query("UPDATE tenants SET tier = 'enterprise', binding = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = $1", [org]));
    expect((await change({ currency: "EUR" }, retailer)).isError).toBeFalsy();
    const rows = (url?: string) => asOwner(async (c) => (await c.query("SELECT currency FROM company_settings WHERE org_id = $1", [org])).rows, url);
    expect(await rows()).toEqual([]);
    expect(await rows(env.TEST_ENTERPRISE_OWNER_URL)).toEqual([{ currency: "EUR" }]);

    // A company we can't place is refused, even while KV still has a copy of its settings.
    await settingsOf(retailer);
    await asOwner((c) => c.query("DELETE FROM tenants WHERE org_id = $1", [org]));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await callToolOk("get_company_settings", {}, retailer)).isError).toBe(true);
  });
});

describe("list_my_companies", () => {
  it("lists the user's own companies, says which one this is, and can't switch", async () => {
    const names = async (token: string) => (await callToolOk("list_my_companies", {}, token)).structuredContent?.companies;
    expect(await names(ola)).toEqual([
      { name: "Ola Bokholder (personal office)", role: "partner", current: false },
      { name: "Kari Partner (personal office)", role: "bookkeeper", current: true },
    ]);
    expect(await names(per)).toEqual([{ name: "Per Annen (personal office)", role: "partner", current: true }]);
    const result = await callToolOk("list_my_companies", {}, ola);
    expect(result.content[0]?.text).toContain("connect it again");
    expect(JSON.stringify(result)).not.toContain(officeOf(ola));
  });
});

describe("an invitation", () => {
  it("can be accepted only by an account with that address, once the address is verified", async () => {
    const made = await callToolOk("invite_member", { email: " Nora@Example.com " }, kari);
    expect(made.structuredContent).toMatchObject({ email: "nora@example.com", role: "bookkeeper", expiresInHours: 48 });
    const link = pathOf(made);

    // Someone else typed Nora's address when signing up. They see nothing, and can't join.
    const nora = new Browser();
    await nora.signUp("Not Really Nora", "nora@example.com");
    const shown = await nora.request(link);
    expect(shown.status).toBe(403);
    expect(await shown.text()).not.toContain("Kari");
    expect((await nora.submit(link, {})).status).toBe(400);
    expect(await officesOf("nora@example.com")).toHaveLength(1);

    // A verified address that isn't the invited one doesn't help either.
    const other = new Browser();
    await other.signUp("Someone Else", "else@example.com");
    await verify("else@example.com");
    expect((await other.request(link)).status).toBe(404);
    expect((await other.submit(link, {})).status).toBe(400);
    expect(await officesOf("else@example.com")).toHaveLength(1);

    await verify("nora@example.com");
    expect(await (await nora.request(link)).text()).toContain("as a bookkeeper");
    expect(locationOf(await nora.submit(link, {})).pathname).toBe("/office");
    expect(await officesOf("nora@example.com")).toContainEqual({ id: officeOf(kari), role: "member" });
    // The link works once.
    expect((await nora.submit(link, {})).status).toBe(400);

    const again = await callToolOk("invite_member", { email: "nora@example.com" }, kari);
    expect(again.content[0]?.text).toContain("already belongs");
  });

  it("replaces an earlier one for the same person, in this office only", async () => {
    const guest = new Browser();
    await guest.signUp("Guest", "guest@example.com");
    await verify("guest@example.com");
    const first = pathOf(await callToolOk("invite_member", { email: "guest@example.com" }, kari));
    const theirs = pathOf(await callToolOk("invite_member", { email: "guest@example.com" }, per));
    const second = pathOf(await callToolOk("invite_member", { email: "guest@example.com", role: "partner" }, kari));
    expect((await guest.request(first)).status).toBe(404);
    expect((await guest.request(theirs)).status).toBe(200);
    expect(await (await guest.request(second)).text()).toContain("as a partner");
  });

  it("is refused for a wrong address, an unknown role, or an office in the arguments", async () => {
    for (const args of [{ email: "nobody" }, { email: "a@example.com", role: "owner" }, { email: "a@example.com", org_id: officeOf(per) }]) {
      expect((await callToolOk("invite_member", args, kari)).isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe("remove_member", () => {
  it("shuts the person out on their next call, while their token is still valid", async () => {
    const personal = await connectAs("Leaving Soon", "leaving@example.com");
    const token = await join(personal, officeOf(kari), "member");
    expect((await callToolOk("get_company_settings", {}, token)).isError).toBeFalsy();
    const removed = await callToolOk("remove_member", { email: "Leaving@example.com" }, kari);
    expect(removed.structuredContent).toEqual({ email: "leaving@example.com", name: "Leaving Soon" });
    expect((await send("tools/list", {}, token)).status).toBe(403);
    // Their own office is untouched.
    expect((await send("tools/list", {}, personal)).status).toBe(200);
    expect((await callToolOk("remove_member", { email: "leaving@example.com" }, kari)).content[0]?.text).toContain("nothing was changed");
  });

  it("can't reach people in another office, and doesn't say that they exist", async () => {
    const real = await callToolOk("remove_member", { email: "per@example.com" }, kari);
    const made = await callToolOk("remove_member", { email: "zzz@example.com" }, kari);
    expect(real.isError).toBe(true);
    expect(JSON.stringify(real).replaceAll("per@", "zzz@")).toBe(JSON.stringify(made));
    expect((await send("tools/list", {}, per)).status).toBe(200);
  });

  it("never removes the caller, so the office keeps a partner", async () => {
    const result = await callToolOk("remove_member", { email: "kari@example.com" }, kari);
    expect(result.isError).toBe(true);
    expect((await send("tools/list", {}, kari)).status).toBe(200);
  });

  it("keeps a removed founder out, also after signing in again or with a link they made", async () => {
    const founder = await connectAs("Founding Partner", "founder@example.com");
    const office = officeOf(founder);
    const second = await join(await connectAs("Second Partner", "second@example.com"), office, "admin");
    const forFriend = pathOf(await callToolOk("invite_member", { email: "pal@example.com", role: "partner" }, founder));
    expect((await callToolOk("remove_member", { email: "founder@example.com" }, second)).isError).toBeFalsy();
    expect((await send("tools/list", {}, founder)).status).toBe(403);

    // The office was the founder's personal one. Signing in must give them a new, empty office instead.
    await new Browser().submit("/sign-in", { email: "founder@example.com", password: "correct horse battery" });
    const offices = await officesOf("founder@example.com");
    expect(offices).toHaveLength(1);
    expect(offices[0]?.id).not.toBe(office);
    expect((await send("tools/list", {}, founder)).status).toBe(403);

    const pal = new Browser();
    await pal.signUp("Pal", "pal@example.com");
    await verify("pal@example.com");
    expect((await pal.request(forFriend)).status).toBe(404);
  });
});
