import { env } from "cloudflare:workers";
import { Client } from "pg";

/** All a query function gets: it can run SQL with parameters, and nothing else. */
export type Query = <Row extends object>(sql: string, params?: unknown[]) => Promise<Row[]>;

/** Hyperdrive answers quickly, but Neon pauses an idle database, and waking it takes a moment. */
const CONNECT_TIMEOUT_MS = 10_000;

/** Whose rows a transaction is about. A tool passes its tenant context, whose company comes from the verified token. */
export interface Tenant {
  readonly orgId: string;
  /** Only for the log. */
  readonly requestId?: string;
}

interface Options {
  /** Lets `run` write. Without it, Postgres refuses every write, even if a query has a bug. */
  write?: boolean;
  /** Only for tests. */
  connectionString?: string;
}

/**
 * The only way to the business data: runs `run` in one transaction that belongs to
 * one company, then closes the connection. What it writes is saved together when it
 * returns. If it throws, or the connection is lost, nothing is saved at all.
 *
 * - The company is set first, for this transaction only (the `true` in set_config).
 *   Every table's row-level security policy compares org_id with it, so Postgres
 *   hides the other companies' rows even if a query forgets its own filter. With
 *   `false`, the company would stay on Hyperdrive's connection for the next caller.
 * - A new Client each time: on Workers, a connection opened by one request
 *   can't be used by another. That is cheap, because it only reaches Hyperdrive,
 *   which keeps the real connections to Neon open and lends one per transaction.
 * - A limited role: the address signs in as stockroom_connector, never the owner.
 * - statement_timeout: a slow query is stopped instead of hanging the tool.
 */
export async function forTenant<T>(
  { orgId, requestId }: Tenant,
  run: (query: Query) => Promise<T>,
  { write = false, connectionString = env.HYPERDRIVE.connectionString }: Options = {},
): Promise<T> {
  if (!orgId) throw new Error("No company, so no database access.");
  const client = new Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  // Without a listener, a dropped connection is an unhandled error that crashes the request.
  // On Workers, pg also reports one when we close the connection ourselves: that is no news.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error(describeDatabaseError("connection lost", error).message, { orgId, requestId });
  });

  try {
    await client.connect().catch((error) => {
      throw describeDatabaseError("connection failed", error);
    });
    try {
      await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
      await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', '10s', true)", [orgId]);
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
