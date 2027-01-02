import { env } from "cloudflare:workers";
import { inTransaction, type Query } from "../src/db/client";

/** One transaction in the shared database, for tests about the connection or the queries and not about routing. */
export function onShared<T>(orgId: string, run: (query: Query) => Promise<T>, options?: { write?: boolean }): Promise<T> {
  return inTransaction(env.HYPERDRIVE.connectionString, { orgId }, run, options);
}
