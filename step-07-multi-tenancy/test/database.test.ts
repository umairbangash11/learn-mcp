import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onShared } from "./shared";
import { inTransaction, type Query } from "../src/db/client";

/** These tests are about the connection, not about sales, so any company will do. */
const readDatabase = <T>(run: (query: Query) => Promise<T>, connectionString?: string) =>
  inTransaction(connectionString ?? env.HYPERDRIVE.connectionString, { orgId: "nobody" }, run);

afterEach(() => vi.restoreAllMocks());

/** Runs something that must fail, and returns its error message. */
async function failure(run: Promise<unknown>): Promise<string> {
  return run.then(
    () => expect.fail("expected an error"),
    (error: Error) => error.message,
  );
}

describe("inTransaction, from inside the Workers runtime", () => {
  it("connects to a real Postgres 18 and passes parameters", async () => {
    const [row] = await readDatabase((query) =>
      query<{ version: string; name: string }>("SELECT current_setting('server_version') AS version, $1::text AS name", [
        "Bjørn's '; DROP TABLE orders; --",
      ]),
    );
    expect(row?.version).toMatch(/^18\./);
    expect(row?.name).toBe("Bjørn's '; DROP TABLE orders; --");
  });

  it("logs nothing when all goes well, even after closing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (let i = 0; i < 5; i++) await readDatabase((query) => query("SELECT 1"));
    await new Promise((resolve) => setTimeout(resolve, 200)); // late socket events
    expect(log.mock.calls).toEqual([]);
  });

  it("signs in as the limited role, never as the owner", async () => {
    expect(await readDatabase((query) => query("SELECT current_user AS name"))).toEqual([{ name: "stockroom_connector" }]);
  });

  it("sets the company for one transaction only, and refuses to run without one", async () => {
    const company = "SELECT current_setting('app.tenant_id', true) AS company";
    expect(await onShared("office-1", (query) => query(company))).toEqual([{ company: "office-1" }]);
    await expect(onShared("", (query) => query(company))).rejects.toThrow("No company");
  });

  it("refuses to write", async () => {
    // 25006 is Postgres's code for a write in a read-only transaction.
    expect(await failure(readDatabase((query) => query("CREATE TABLE oops (id int)")))).toBe(
      "Database query failed (25006)",
    );
  });

  it("answers 20 overlapping requests, each with its own result, and closes every connection", async () => {
    const numbers = Array.from({ length: 20 }, (_, i) => i);
    const answers = await Promise.all(
      numbers.map((n) => readDatabase((query) => query<{ n: number }>("SELECT $1::int AS n, pg_sleep(0.05)", [n]))),
    );
    expect(answers.map(([row]) => row?.n)).toEqual(numbers);

    const open = () =>
      readDatabase((query) =>
        query<{ open: number }>(
          "SELECT count(*)::int AS open FROM pg_stat_activity WHERE query LIKE '%pg_sleep(0.05)%' AND pid <> pg_backend_pid()",
        ),
      );
    // Postgres needs a moment to notice a closed connection.
    await vi.waitFor(async () => expect((await open())[0]?.open).toBe(0), { timeout: 5_000 });
  });

  it("closes the connection after a failed query", async () => {
    await failure(readDatabase((query) => query("SELECT 1 / 0 AS failed_on_purpose")));
    await vi.waitFor(
      async () => {
        const rows = await readDatabase((query) =>
          query("SELECT 1 FROM pg_stat_activity WHERE query LIKE '%failed_on_purpose%' AND pid <> pg_backend_pid()"),
        );
        expect(rows).toEqual([]);
      },
      { timeout: 5_000 },
    );
  });

  it("keeps the message for a mistake in our SQL", async () => {
    expect(await failure(readDatabase((query) => query("SELECT * FROM no_such_table")))).toBe(
      'Database query failed (42P01): relation "no_such_table" does not exist',
    );
  });

  it("never puts the address, user or password in an error or a log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const wrongPassword = new URL(env.HYPERDRIVE.connectionString);
    wrongPassword.password = "wrong-password";
    const nobodyListening = new URL(env.HYPERDRIVE.connectionString);
    nobodyListening.port = "1";

    for (const url of [wrongPassword, nobodyListening]) {
      const message = await failure(readDatabase((query) => query("SELECT 1"), url.href));
      expect(message).toMatch(/^Database connection failed \(.+\)$/);
      const seen = message + JSON.stringify(log.mock.calls.map((call) => call.map(String)));
      for (const secret of [url.password, url.hostname, url.username]) expect(seen).not.toContain(secret);
    }
  });

  it("survives a dropped connection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = await failure(readDatabase((query) => query("SELECT pg_terminate_backend(pg_backend_pid())")));
    expect(message).toMatch(/^Database query failed/);
    // The next request gets a new connection and works.
    expect(await readDatabase((query) => query("SELECT 1 AS ok"))).toEqual([{ ok: 1 }]);
    expect(JSON.stringify(log.mock.calls.map((call) => call.map(String)))).not.toContain("127.0.0.1");
  });
});
