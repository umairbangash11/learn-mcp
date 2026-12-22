import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";

/*
 * A small migration runner. It applies the numbered .sql files in a folder, in
 * order and once each, and records them in the table schema_migrations. The
 * tests run this same code, so they check the migrations Neon will get.
 */

interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

/** Any fixed number works, as long as every run of this script uses the same one. */
const LOCK_ID = 5_005_005;

async function readMigrations(folder: string): Promise<Migration[]> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  const numbers = new Set<string>();
  const migrations: Migration[] = [];
  for (const name of names) {
    const number = /^(\d{3})_[a-z0-9_]+\.sql$/.exec(name)?.[1];
    if (!number) throw new Error(`${name}: name migrations like 001_flat_sales.sql.`);
    if (numbers.has(number)) throw new Error(`Two migrations have the number ${number}.`);
    numbers.add(number);
    // Git on Windows may change line endings, which must not count as an edit.
    const sql = (await readFile(join(folder, name), "utf8")).replaceAll("\r\n", "\n");
    migrations.push({ name, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  return migrations;
}

/** Applies what hasn't run yet and returns those names. `client` must be a direct connection. */
export async function migrate(client: Client, folder: string): Promise<string[]> {
  const migrations = await readMigrations(folder);

  // One run at a time: a second one waits here until the first has finished.
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows: applied } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public.schema_migrations ORDER BY name",
    );

    // What already ran must be exactly the first files in the folder, unchanged.
    for (const [i, done] of applied.entries()) {
      const file = migrations[i];
      if (file?.name !== done.name) {
        throw new Error(`${done.name} already ran, but the files don't match that order. Add new migrations at the end.`);
      }
      if (file.checksum !== done.checksum) {
        throw new Error(`${done.name} was edited after it ran. Undo the edit and add a new migration instead.`);
      }
    }

    const pending = migrations.slice(applied.length);
    for (const { name, sql, checksum } of pending) {
      // The change and its record succeed together or not at all.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${name} failed and was rolled back.`, { cause: error });
      }
    }
    return pending.map((m) => m.name);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}
