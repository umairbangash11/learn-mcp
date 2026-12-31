import { env } from "cloudflare:workers";
import { Client } from "pg";

/** All a query function gets: it can run SQL with parameters, and nothing else. */
export type Query = <Row extends object>(sql: string, params?: unknown[]) => Promise<Row[]>;

/** Hyperdrive answers quickly, but Neon pauses an idle database, and waking it takes a moment. */
const CONNECT_TIMEOUT_MS = 10_000;

/**
 * Runs `run` against Neon in one read-only transaction, then closes the
 * connection. Every tool that only reads business data goes through here.
 *
 * - A new Client each time: on Workers, a connection opened by one request
 *   can't be used by another. That is cheap, because it only reaches Hyperdrive,
 *   which keeps the real connections to Neon open and lends one per transaction.
 * - One transaction: Hyperdrive may use another connection for the next one, so
 *   a setting must be made with SET LOCAL, inside the transaction that needs it.
 * - A limited role: the address signs in as stockroom_connector, never the owner.
 * - READ ONLY: Postgres itself refuses a write, even if a query has a bug.
 * - statement_timeout: a slow query is stopped instead of hanging the tool.
 */
export function readDatabase<T>(run: (query: Query) => Promise<T>, connectionString?: string): Promise<T> {
  return inTransaction("BEGIN READ ONLY", run, connectionString);
}

/**
 * The same, but `run` may write. Everything it writes is saved together when it
 * returns. If it throws, or the connection is lost, nothing is saved at all.
 */
export function writeDatabase<T>(run: (query: Query) => Promise<T>, connectionString?: string): Promise<T> {
  return inTransaction("BEGIN", run, connectionString);
}

async function inTransaction<T>(
  begin: "BEGIN" | "BEGIN READ ONLY",
  run: (query: Query) => Promise<T>,
  connectionString: string = env.HYPERDRIVE.connectionString,
): Promise<T> {
  const client = new Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  // Without a listener, a dropped connection is an unhandled error that crashes the request.
  // On Workers, pg also reports one when we close the connection ourselves: that is no news.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error(describeDatabaseError("connection lost", error).message);
  });

  try {
    await client.connect().catch((error) => {
      throw describeDatabaseError("connection failed", error);
    });
    try {
      await client.query(`${begin}; SET LOCAL statement_timeout = '10s'`);
      const result = await run(async <Row extends object>(sql: string, params: unknown[] = []) => {
        return (await client.query<Row>(sql, params)).rows;
      });
      // After a failed query that `run` ignored, Postgres answers COMMIT with ROLLBACK, and no error.
      const { command } = await client.query("COMMIT");
      if (command !== "COMMIT") throw new Error("The transaction was rolled back, so nothing was saved.");
      return result;
    } catch (error) {
      // Undo at once, rather than when Hyperdrive notices that we left.
      await client.query("ROLLBACK").catch(() => {});
      throw describeDatabaseError("query failed", error);
    }
  } finally {
    // Closing also ends a transaction that failed. A failure to close must not hide the real error.
    closing = true;
    await client.end().catch(() => {});
  }
}

/**
 * A new error that is safe to log. The original can hold the database's host
 * and user name, or values from a customer's row, so only its code is kept:
 * look it up at https://www.postgresql.org/docs/current/errcodes-appendix.html.
 * Class 42 is a mistake in our own SQL, so there the message is kept too.
 */
export function describeDatabaseError(what: string, error: unknown): Error {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  // An error from our own code, not from Postgres or the network, passes through unchanged.
  if (typeof code !== "string" && what === "query failed" && error instanceof Error) return error;
  const timedOut = /time(d )?out/i.test(String(message));
  const known = typeof code === "string" ? code : timedOut ? "timed out" : "no code";
  const detail = known.startsWith("42") ? `: ${String(message)}` : "";
  return new Error(`Database ${what} (${known})${detail}`);
}
