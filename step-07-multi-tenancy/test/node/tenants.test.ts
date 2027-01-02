import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateAll } from "../../db/migrate-all.ts";
import { seedCompany } from "../../db/seed.ts";
import { makeEnterprise, readEntry } from "../../db/tenants.ts";
import { createMigratedDatabase, type OwnDatabase } from "./database.ts";

let database: OwnDatabase;
let owner: Client;
beforeAll(async () => {
  database = await createMigratedDatabase();
  owner = database.client;
  await owner.query("INSERT INTO tenants (org_id) VALUES ('office-1'), ('office-2'), ('office-with-sales')");
  await seedCompany(owner, "office-with-sales");
}, 60_000);
afterAll(() => database?.drop());

const SHARED = { tier: "shared", binding: "HYPERDRIVE" };

describe("giving a company its own database", () => {
  it("refuses a company that would lose sight of its sales, and one that doesn't exist", async () => {
    await expect(makeEnterprise(owner, "office-with-sales", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow("has rows in the shared customers");
    expect(await readEntry(owner, "office-with-sales")).toEqual(SHARED);
    await expect(makeEnterprise(owner, "nobody", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow("Sign up first");
    expect(await readEntry(owner, "nobody")).toBeNull();
  });

  it("works once, and never gives two companies the same database", async () => {
    await makeEnterprise(owner, "office-1", "HYPERDRIVE_ENTERPRISE");
    expect(await readEntry(owner, "office-1")).toEqual({ tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" });
    await expect(makeEnterprise(owner, "office-1", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow("already on the enterprise tier");
    await expect(makeEnterprise(owner, "office-2", "HYPERDRIVE_ENTERPRISE")).rejects.toMatchObject({ code: "23505" });
    expect(await readEntry(owner, "office-2")).toEqual(SHARED);
  });

  it("can't mix up the tier and the database", async () => {
    // 23514 is Postgres's code for a broken CHECK rule.
    await expect(makeEnterprise(owner, "office-2", "HYPERDRIVE")).rejects.toMatchObject({ code: "23514" });
    await expect(owner.query("UPDATE tenants SET binding = 'HYPERDRIVE_OTHER' WHERE org_id = 'office-2'")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("migrating every database", () => {
  it("goes on after a failure, and says which one failed", async () => {
    const broken = new Error("down");
    const outcomes = await migrateAll(["first", "second", "third"], async (name) => {
      if (name === "second") throw broken;
      return [`${name}.sql`];
    });
    expect(outcomes).toEqual([
      { name: "first", applied: ["first.sql"] },
      { name: "second", error: broken },
      { name: "third", applied: ["third.sql"] },
    ]);
  });
});

it("no tool knows about tiers or databases", () => {
  const folder = join(import.meta.dirname, "../../src/tools");
  const files = readdirSync(folder);
  expect(files.length).toBeGreaterThan(7);
  for (const file of files) {
    const text = readFileSync(join(folder, file), "utf8");
    // errors.ts writes the tier to the log, and does nothing else with it.
    if (file !== "errors.ts") expect(text, file).not.toMatch(/\btier\b|\broute\b/);
    expect(text, file).not.toMatch(/HYPERDRIVE|db\/client|cloudflare:workers/);
  }
});
