import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../../db/migrate.ts";

/** Each test gets an empty database of its own, on the test run's Postgres. */
let folder: string;
let url: URL;
let client: Client;

async function connect(address: URL): Promise<Client> {
  const connected = new Client({ connectionString: address.href });
  await connected.connect();
  return connected;
}

/** Runs one statement on the server's main test database. */
async function onServer(sql: string): Promise<void> {
  const admin = await connect(new URL(process.env.TEST_DATABASE_URL ?? ""));
  await admin.query(sql);
  await admin.end();
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "learn-mcp-migrations-"));
  url = new URL(process.env.TEST_DATABASE_URL ?? "");
  url.pathname = `/migrate_${randomBytes(6).toString("hex")}`;
  await onServer(`CREATE DATABASE ${url.pathname.slice(1)}`);
  client = await connect(url);
});

afterEach(async () => {
  await client.end();
  await onServer(`DROP DATABASE ${url.pathname.slice(1)}`);
  await rm(folder, { recursive: true });
});

const add = (name: string, sql: string) => writeFile(join(folder, name), sql);

async function tables(): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
  );
  return rows.map((r) => r.name);
}

describe("migrate", () => {
  it("applies files in number order, once", async () => {
    await add("002_fill.sql", "INSERT INTO city VALUES ('Tromsø');");
    await add("001_create.sql", "CREATE TABLE city (name text);");
    expect(await migrate(client, folder)).toEqual(["001_create.sql", "002_fill.sql"]);
    expect(await migrate(client, folder)).toEqual([]);

    await add("003_more.sql", "INSERT INTO city VALUES ('Bodø');");
    expect(await migrate(client, folder)).toEqual(["003_more.sql"]);
    expect((await client.query("SELECT name FROM city")).rows).toEqual([{ name: "Tromsø" }, { name: "Bodø" }]);
  });

  it("rolls back a file that fails halfway, and can be run again once it's fixed", async () => {
    await add("001_ok.sql", "CREATE TABLE first (id int);");
    await add("002_bad.sql", "CREATE TABLE second (id int); SELECT * FROM missing;");
    await expect(migrate(client, folder)).rejects.toThrow("002_bad.sql failed and was rolled back.");
    expect(await tables()).toEqual(["first", "schema_migrations"]);

    await add("002_bad.sql", "CREATE TABLE second (id int);");
    expect(await migrate(client, folder)).toEqual(["002_bad.sql"]);
  });

  it("refuses a file that was edited after it ran, but not one with new line endings", async () => {
    await add("001_create.sql", "CREATE TABLE city (\n  name text\n);\n");
    await migrate(client, folder);
    await add("001_create.sql", "CREATE TABLE city (\r\n  name text\r\n);\r\n");
    expect(await migrate(client, folder)).toEqual([]);
    await add("001_create.sql", "CREATE TABLE city (\n  name text NOT NULL\n);\n");
    await expect(migrate(client, folder)).rejects.toThrow("001_create.sql was edited after it ran");
  });

  it("refuses a new file placed before one that already ran", async () => {
    await add("002_b.sql", "CREATE TABLE b (id int);");
    await migrate(client, folder);
    await add("001_a.sql", "CREATE TABLE a (id int);");
    await expect(migrate(client, folder)).rejects.toThrow("Add new migrations at the end");
    expect(await tables()).not.toContain("a");
  });

  it("refuses badly named files and repeated numbers", async () => {
    await add("1-create.sql", "SELECT 1;");
    await expect(migrate(client, folder)).rejects.toThrow("name migrations like 001_flat_sales.sql");
    await rm(join(folder, "1-create.sql"));
    await add("001_a.sql", "SELECT 1;");
    await add("001_b.sql", "SELECT 1;");
    await expect(migrate(client, folder)).rejects.toThrow("Two migrations have the number 001");
  });

  it("lets two runs start together without applying anything twice", async () => {
    await add("001_create.sql", "CREATE TABLE city (name text); SELECT pg_sleep(0.3);");
    const other = await connect(url);
    const results = await Promise.all([migrate(client, folder), migrate(other, folder)]);
    await other.end();
    expect(results.flat()).toEqual(["001_create.sql"]);
  });
});
