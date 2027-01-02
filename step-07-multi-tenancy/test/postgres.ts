import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, escapeLiteral } from "pg";
import { migrate } from "../db/migrate.ts";

/*
 * Vitest runs this once, before any test. It starts a real Postgres 18 (the same
 * major version as Neon) that belongs to this test run only: its own folder, a
 * free port and a random password. It is stopped and deleted afterwards.
 *
 * The programs come from the embedded-postgres package. We run them ourselves
 * because its own stop() kills the server by force, which on Windows leaves a
 * Postgres process behind after every run. `pg_ctl stop` shuts it down properly.
 */
interface Programs {
  initdb: string;
  pg_ctl: string;
  postgres: string;
}

function run(program: string, args: string[]): void {
  // No pipes: the server would inherit them and keep this process waiting.
  const { status, error } = spawnSync(program, args, { stdio: "ignore", windowsHide: true, timeout: 60_000 });
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} stopped with code ${status}.`);
}

export default async function setup() {
  const system = process.platform === "win32" ? "windows" : process.platform;
  const programs: Programs = await import(`@embedded-postgres/${system}-${process.arch}`);
  if (system !== "windows") for (const file of [programs.initdb, programs.pg_ctl, programs.postgres]) chmodSync(file, 0o755);

  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  const folder = await mkdtemp(join(tmpdir(), "learn-mcp-step-07-"));
  const data = join(folder, "data");
  const passwordFile = join(folder, "password");
  const logFile = join(folder, "log");

  let running = false;
  const stop = (mode: "fast" | "immediate") => {
    if (!running) return;
    running = false;
    run(programs.pg_ctl, ["stop", "-D", data, "-m", mode, "-w"]);
  };
  // If Vitest exits early, don't leave the server running.
  const stopOnExit = () => stop("immediate");
  process.once("exit", stopOnExit);

  const teardown = async () => {
    stop("fast");
    process.off("exit", stopOnExit);
    // Windows can hold the files for a moment after the server stops.
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };

  try {
    await writeFile(passwordFile, url.password);
    // UTF8 and C on every computer, so letters like ø and the sort order don't depend on it.
    run(programs.initdb, [
      "-D", data, "-U", url.username, `--pwfile=${passwordFile}`,
      "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C", "--no-sync",
    ]);
    // Reachable from this computer only. fsync is off because the data is thrown away.
    const options = `-p ${url.port} -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=off`;
    running = true;
    run(programs.pg_ctl, ["start", "-D", data, "-l", logFile, "-o", options, "-w"]);

    const admin = new Client({ connectionString: new URL("/postgres", url).href });
    await admin.connect();
    // The second one stands for the large retailer's own database.
    const databases = [url, new URL(process.env.TEST_ENTERPRISE_URL ?? "")];
    for (const { pathname } of databases) await admin.query(`CREATE DATABASE ${pathname.slice(1)}`);
    await admin.end();

    for (const { href } of databases) {
      const client = new Client({ connectionString: href });
      await client.connect();
      await migrate(client, join(import.meta.dirname, "../db/migrations"));
      await client.end();
    }
    const client = new Client({ connectionString: url.href });
    await client.connect();
    // Test files run side by side, and several have a dedicated company, but there is one
    // dedicated test database. test/node/tenants.test.ts checks this rule on its own database.
    await client.query("DROP INDEX one_company_per_dedicated_database");
    // What `npm run db:role` and Neon's password reset do on a real branch.
    await client.query(`ALTER ROLE stockroom_connector LOGIN PASSWORD ${escapeLiteral(process.env.TEST_CONNECTOR_PASSWORD ?? "")}`);
    await client.end();
  } catch (error) {
    const log = await readFile(logFile, "utf8").catch(() => "");
    await teardown().catch(() => {});
    throw new Error(`The test database didn't start.\n${log}`, { cause: error });
  }
  return teardown;
}
