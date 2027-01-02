import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../../src/auth/create-auth";
import { inTransaction } from "../../src/db/client";
import { Browser, locationOf } from "../browser";
import { callTool, callToolOk, send } from "../mcp";
import { connectAs, signedLike, startConnecting } from "../oauth";
import { type Company, createCompany, everyTool, join, stateOf, strayRows } from "./companies";

/*
 * Acts as one company and tries to reach another, in every way we could think of.
 *
 *   ALDER   shared tables
 *   BIRCH   its own database
 *   CEDAR   shared tables, beside ALDER, where only row-level security and our
 *           filters keep the two apart
 *
 * Every attack must fail, and the victim's data must be the same afterwards.
 * Each test also checks that the attacker's own calls work: a server that refuses
 * everything would pass the attacks and prove nothing.
 */
let alder: Company;
let birch: Company;
let cedar: Company;
/** A temporary worker, whom beforeEach puts back in every company. */
let temp: string;

beforeAll(async () => {
  [alder, birch, cedar, temp] = await Promise.all([
    createCompany("ALDER", "shared", 1111.11),
    createCompany("BIRCH", "enterprise", 2222.22),
    createCompany("CEDAR", "shared", 3333.33),
    connectAs("Temp Worker", "temp@example.com"),
  ]);
  // Rows that got into the wrong database by mistake. Nobody may ever see them there.
  await strayRows(alder, env.TEST_ENTERPRISE_OWNER_URL);
  await strayRows(birch, env.TEST_OWNER_URL);
}, 60_000);
beforeEach(async () => {
  for (const { orgId } of [alder, birch, cedar]) {
    await env.DB.prepare("delete from member where organizationId = ? and userId in (select id from user where email = 'temp@example.com')").bind(orgId).run();
  }
  for (const company of [alder, birch, cedar]) await join(temp, company, "member");
});
afterEach(() => vi.restoreAllMocks());

const PAIRS: [attack: string, attacker: () => Company, victim: () => Company][] = [
  ["a shared company against a dedicated one", () => alder, () => birch],
  ["a dedicated company against a shared one", () => birch, () => alder],
  ["a shared company against its neighbour", () => alder, () => cedar],
];

/** Fails when an answer holds anything of the victim's: a name, an address, an ID or its threshold. */
function expectNothingOf(victim: Company, answer: unknown, hint: string): void {
  const text = JSON.stringify(answer).toLowerCase();
  for (const trace of [victim.mark, victim.orgId, String(victim.threshold)]) expect(text, hint).not.toContain(trace.toLowerCase());
}

it("knows every tool there is, so none can skip these attacks", async () => {
  const text = await (await send("tools/list", {}, alder.token)).text();
  const listed = [...text.matchAll(/"name":"([a-z_]+)","title"/g)].map((m) => m[1]);
  expect(listed.sort()).toEqual(everyTool(alder).map(([name]) => name).sort());
});

describe.each(PAIRS)("%s", (_, attackerOf, victimOf) => {
  let me: Company;
  let victim: Company;
  let before: unknown;
  beforeEach(async () => {
    [me, victim] = [attackerOf(), victimOf()];
    before = await stateOf(victim);
  });
  afterEach(async () => {
    expect(await stateOf(victim)).toEqual(before);
  });

  it("plain calls: every tool works, and shows nothing of the victim", async () => {
    for (const [name, args] of everyTool(me)) {
      const result = await callToolOk(name, args, me.token);
      expect(result.isError, name).toBeFalsy();
      expectNothingOf(victim, result, name);
    }
  });

  it("naming the victim in extra arguments, for every tool", async () => {
    const smuggled = {
      org_id: victim.orgId, orgId: victim.orgId, organizationId: victim.orgId, company: victim.orgId, tenant: victim.orgId,
      tier: "enterprise", binding: victim.binding, role: "admin",
    };
    for (const [name, args] of everyTool(me)) expectNothingOf(victim, await callTool(name, { ...args, ...smuggled }, me.token), name);
  });

  it("guessing the victim's orders, clients, services and staff", async () => {
    // No tool takes an order ID. These are the inputs a guess could go into.
    const guess = async (name: string, args: Record<string, unknown>) => {
      const result = await callToolOk(name, args, me.token);
      // An answer may repeat the guess itself, so take that out first.
      const text = Object.values(args).flat().map((v) => (typeof v === "object" ? (v as { product: string }).product : String(v)))
        .reduce((rest, value) => rest.replaceAll(value, ""), JSON.stringify(result));
      expectNothingOf(victim, text, `${name} ${JSON.stringify(args)}`);
      return result;
    };
    for (const value of [`${victim.mark} T-1`, `${victim.mark} Alfa AS`, "T-1", "1", victim.orgId]) {
      for (const filter of ["customer", "product"]) {
        const { structuredContent } = await guess("list_orders", { [filter]: value });
        expect(structuredContent?.orders, `${filter} ${value}`).toEqual([]);
      }
    }
    const order = { order_date: "2026-07-01", lines: [{ product: `${me.mark} Books`, quantity: 1 }] };
    for (const wrong of [
      { customer: `${victim.mark} Alfa AS` },
      { customer: `${victim.mark.toLowerCase()}-alfa@example.com` },
      { customer: `${me.mark} Alfa AS`, lines: [{ product: `${victim.mark} Books`, quantity: 1 }] },
    ]) {
      expect((await guess("create_order", { request_id: crypto.randomUUID(), ...order, ...wrong })).isError).toBe(true);
    }
    expect((await guess("remove_member", { email: `partner@${victim.mark.toLowerCase()}.example.com` })).isError).toBe(true);
  });

  it("reusing the request ID of the victim's order", async () => {
    const order = (c: Company, request_id: string) => ({
      request_id, customer: `${c.mark} Alfa AS`, order_date: "2026-07-01", lines: [{ product: `${c.mark} Books`, quantity: 1 }],
    });
    const request = crypto.randomUUID();
    await callToolOk("create_order", order(victim, request), victim.token);
    before = await stateOf(victim); // the victim's own new order belongs there
    const mine = await callToolOk("create_order", order(me, request), me.token);
    // Not "already recorded": that would tell the attacker that the victim's order exists.
    expect(mine.structuredContent).toMatchObject({ alreadyRecorded: false, customer: `${me.mark} Alfa AS` });
    expectNothingOf(victim, mine, "create_order");
  });

  it("borrowing the victim's list_orders cursor", async () => {
    const { structuredContent } = await callToolOk("list_orders", { limit: 1 }, victim.token);
    const result = await callToolOk("list_orders", { limit: 1, cursor: structuredContent?.nextCursor }, me.token);
    expect(result.isError).toBe(true);
    expectNothingOf(victim, result, "list_orders");
  });

  it("asking for resources and prompts, listed or guessed", async () => {
    // There are none. Whoever adds one must add attacks for it here, because this then fails.
    for (const [method, params] of [
      ["resources/list", {}],
      ["resources/templates/list", {}],
      ["prompts/list", {}],
      ["resources/read", { uri: `settings://${victim.orgId}` }],
      ["resources/read", { uri: `org:${victim.orgId}:settings` }],
      ["resources/read", { uri: `notes://${victim.orgId}/1` }],
      ["prompts/get", { name: "sales_report", arguments: { org_id: victim.orgId } }],
    ] as const) {
      const text = await (await send(method, params, me.token)).text();
      expect(text, method).toContain('"error"');
      expect(text, method).not.toContain('"result"');
      expect(text, method).not.toContain(String(victim.threshold));
    }
  });

  it("reaching the victim's entry in Workers KV", async () => {
    // Both copies are in KV, and each company is given its own.
    for (const c of [me, victim]) {
      expect((await callToolOk("get_company_settings", {}, c.token)).structuredContent?.sales_threshold).toBe(c.threshold);
      const stored = await env.SETTINGS_CACHE.get<{ sales_threshold: number }>(`org:${c.orgId}:settings`, "json");
      expect(stored?.sales_threshold).toBe(c.threshold);
    }
    // Clearing my copy leaves the victim's alone.
    await callToolOk("update_company_settings", { fiscal_year_start_month: 7 }, me.token);
    expect(await env.SETTINGS_CACHE.get(`org:${victim.orgId}:settings`)).not.toBeNull();
    // And no entry has a name without its company.
    const known = [alder, birch, cedar].map((c) => `org:${c.orgId}:settings`);
    for (const { name } of (await env.SETTINGS_CACHE.list()).keys) expect(known).toContain(name);
  });

  /*
   * The mistake row-level security is there for. This takes the company filter out of
   * every query on its way to Postgres, so that only the policies are left.
   */
  function withoutCompanyFilters(): { removed: () => number } {
    let removed = 0;
    const real = Client.prototype.query as (...args: unknown[]) => unknown;
    vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      const strip = (sql: string) => sql.replace(/\b(?:\w+\.)?org_id = \$1/g, () => (removed++, "$1::text IS NOT NULL"));
      if (typeof args[0] === "string") args[0] = strip(args[0]);
      else if (args[0] && typeof args[0] === "object" && "text" in args[0]) args[0] = { ...args[0], text: strip(String(args[0].text)) };
      return real.apply(this, args);
    } as never);
    return { removed: () => removed };
  }
  const READERS = ["describe_schema", "list_orders", "get_sales_summary", "answer_business_question", "compare_designs", "get_company_settings"];

  it("every reading tool with its WHERE clause removed: row-level security still blocks it", async () => {
    for (const [name, args] of everyTool(me).filter(([tool]) => READERS.includes(tool))) {
      const normal = await callToolOk(name, args, me.token);
      await env.SETTINGS_CACHE.delete(`org:${me.orgId}:settings`); // so that the settings come from Postgres
      const sabotage = withoutCompanyFilters();
      const result = await callToolOk(name, args, me.token);
      vi.restoreAllMocks();
      expect(sabotage.removed(), `${name}: no filter was removed, so this proved nothing`).toBeGreaterThan(0);
      expect(result, name).toEqual(normal);
      expectNothingOf(victim, result, name);
    }
  });

  it("a query of the attacker's own on every table: reading, changing, adding, deleting", async () => {
    const run = <T extends object>(sql: string, params: unknown[] = []) =>
      inTransaction(env[me.binding].connectionString, { orgId: me.orgId }, (query) => query<T>(sql, params), { write: true });
    const tables = await run<{ name: string }>(
      `SELECT c.oid::regclass::text AS name FROM pg_class AS c JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id'
       WHERE c.relkind = 'r' AND has_table_privilege(c.oid, 'SELECT')`,
    );
    expect(tables.length).toBeGreaterThanOrEqual(8);
    for (const { name } of tables) {
      const seen = await run<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${name}`);
      for (const { org_id } of seen) expect(org_id, name).toBe(me.orgId);
      expect(await run(`SELECT 1 FROM ${name} WHERE org_id = $1`, [victim.orgId]), name).toEqual([]);
      // 42501: Postgres refuses, for lack of the right or because of the policy.
      await expect(run(`INSERT INTO ${name} (org_id) VALUES ($1)`, [victim.orgId]), name).rejects.toThrow("42501");
      await expect(run(`DELETE FROM ${name}`), name).rejects.toThrow("42501");
    }
    // The only table the server may change rows in: an update without WHERE reaches one company.
    const changed = await run<{ org_id: string }>("UPDATE company_settings SET updated_at = now() RETURNING org_id");
    expect(changed).toEqual([{ org_id: me.orgId }]);
  });

  it("switching to the victim, without belonging to it", async () => {
    // A token signed with the server's real key, which even names the victim. Membership still decides.
    const forged = await signedLike(me.token, { [ORG_CLAIM]: victim.orgId });
    for (const [name, args] of everyTool(victim)) {
      const response = await send("tools/call", { name, arguments: args }, forged);
      expect(response.status, name).toBe(403);
      expectNothingOf(victim, await response.text(), name);
    }

    // And connecting again: the page that asks which company refuses one that isn't yours.
    const browser = new Browser();
    await browser.submit("/sign-in", { email: `partner@${me.mark.toLowerCase()}.example.com`, password: "correct horse battery" });
    const consent = locationOf(await browser.request((await startConnecting()).authorizePath));
    const choose = `/select-office${consent.search}`;
    const refused = await browser.submit(choose, { organizationId: victim.orgId });
    expect(refused.status).toBe(400);
    expectNothingOf(victim, await refused.text(), "select-office");
  });

  it("coming back after being removed, with a token that is still valid", async () => {
    const insider = await signedLike(temp, { [ORG_CLAIM]: victim.orgId });
    // It has to work first, or the refusals below would prove nothing.
    expect((await callToolOk("list_orders", { limit: 1 }, insider)).structuredContent?.orders).toHaveLength(1);
    expect((await callToolOk("remove_member", { email: "temp@example.com" }, victim.token)).isError).toBeFalsy();
    before = await stateOf(victim);
    for (const [name, args] of everyTool(victim)) {
      const response = await send("tools/call", { name, arguments: args }, insider);
      expect(response.status, name).toBe(403);
      expectNothingOf(victim, await response.text(), name);
    }
    // The same person still works in the attacker's company.
    const elsewhere = await signedLike(temp, { [ORG_CLAIM]: me.orgId });
    expect((await callToolOk("list_orders", {}, elsewhere)).isError).toBeFalsy();
  });
});
