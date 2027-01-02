import { env } from "cloudflare:workers";
import { inTransaction, type Query } from "../db/client";
import type { TenantContext } from "./context";

/** Where a company's business data lives: the shared tables, or a database of its own. */
export type Tier = "shared" | "enterprise";

/** The Hyperdrive bindings a company can be sent to. A new dedicated customer is added here and in cloudflare.config.ts. */
const DATABASES = {
  HYPERDRIVE: () => env.HYPERDRIVE,
  HYPERDRIVE_ENTERPRISE: () => env.HYPERDRIVE_ENTERPRISE,
} as const;
type Binding = keyof typeof DATABASES;

/** One company's database, or the reason why we don't know it. */
export type Route =
  | { readonly tier: Tier; readonly binding: Binding; readonly error?: undefined }
  | { readonly tier: null; readonly error: Error };

/** The tier list has no usable entry for this company. Trying again can't help. */
export class NoDatabaseForCompany extends Error {}

/**
 * Looks up the company's database in the tier list, which is in the shared database.
 *
 * It never guesses: without an answer, the route holds the error, and every database
 * call of this request fails with it. The request itself goes on, so the app can still
 * list the tools, and a sales tool can explain the problem to the model.
 */
export async function findRoute(orgId: string, requestId: string): Promise<Route> {
  try {
    const [row] = await inTransaction(env.HYPERDRIVE.connectionString, { orgId, requestId }, (query) =>
      query<{ tier: string; binding: string }>("SELECT tier, binding FROM tenants WHERE org_id = $1", [orgId]),
    );
    if (!row) throw new NoDatabaseForCompany("The company isn't in the tier list.");
    const { tier, binding } = row;
    if (tier === "shared" && binding === "HYPERDRIVE") return { tier, binding };
    if (tier === "enterprise" && binding !== "HYPERDRIVE" && Object.hasOwn(DATABASES, binding)) {
      return { tier, binding: binding as Binding };
    }
    throw new NoDatabaseForCompany(`The tier list sends the company to ${tier}/${binding}, which this server doesn't have.`);
  } catch (error) {
    return { tier: null, error: error as Error };
  }
}

/**
 * The only way from a tool to business data: runs `run` in one transaction, for the
 * caller's company, in that company's own database. A tool can't tell which one it is.
 *
 * If that database is down, this fails. It never tries another: the shared tables
 * would show a dedicated customer no orders, and a new order would be lost there.
 */
export async function forTenant<T>(
  { orgId, requestId, route }: Pick<TenantContext, "orgId" | "requestId" | "route">,
  run: (query: Query) => Promise<T>,
  options?: { write?: boolean },
): Promise<T> {
  if (route.error) throw route.error;
  const result = await inTransaction(DATABASES[route.binding]().connectionString, { orgId, requestId }, run, options);
  // Shows afterwards which database each company's calls reached. Never the SQL or the rows.
  console.info("database call", { orgId, tier: route.tier, database: route.binding, requestId });
  return result;
}

/** Adds a new office to the tier list, on the shared tier. Doing it twice changes nothing. */
export async function registerCompany(orgId: string): Promise<void> {
  await inTransaction(
    env.HYPERDRIVE.connectionString,
    { orgId },
    (query) => query("INSERT INTO tenants (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING", [orgId]),
    { write: true },
  );
}
