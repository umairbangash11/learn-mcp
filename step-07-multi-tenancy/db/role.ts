import { randomBytes } from "node:crypto";
import { type Client, escapeIdentifier, escapeLiteral } from "pg";
import { findWaysAround } from "./isolation.ts";

/** The role the server connects as. db/migrations/005_connector_role.sql creates it. */
export const CONNECTOR = "stockroom_connector";

/** Everything the connector may do, table by table. Anything more or less is a problem. */
export const CONNECTOR_GRANTS: Record<string, string[]> = {
  "public.categories": ["SELECT"],
  "public.company_settings": ["INSERT", "SELECT", "UPDATE"],
  "public.customers": ["SELECT"],
  "public.order_items": ["INSERT", "SELECT"],
  "public.orders": ["INSERT", "SELECT"],
  "public.products": ["SELECT"],
  // One column only: a new office gets the shared tier, and the server can't choose another.
  "public.tenants": ["INSERT(org_id)", "SELECT"],
  "staging.flat_sales": ["SELECT"],
};

export interface RoleReport {
  canLogin: boolean;
  problems: string[];
}

/** Asks Postgres what a role can really do, and compares it with what it should be able to do. */
export async function inspectRole(client: Client, role = CONNECTOR, grants = CONNECTOR_GRANTS): Promise<RoleReport> {
  const { rows } = await client.query<{ rolcanlogin: boolean; [attribute: string]: boolean }>(
    `SELECT rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication
     FROM pg_roles WHERE rolname = $1`,
    [role],
  );
  const found = rows[0];
  if (!found) return { canLogin: false, problems: [`${role} doesn't exist. Run the migrations first.`] };
  const { rolcanlogin: canLogin, ...powers } = found;
  const problems = Object.keys(powers).filter((power) => powers[power]).map((power) => `${role} has ${power}.`);

  // Being a member of another role, such as neon_superuser, brings that role's rights along.
  const memberships = await client.query<{ name: string }>(
    `SELECT g.rolname AS name FROM pg_auth_members AS m
     JOIN pg_roles AS g ON g.oid = m.roleid JOIN pg_roles AS r ON r.oid = m.member WHERE r.rolname = $1`,
    [role],
  );
  problems.push(...memberships.rows.map(({ name }) => `${role} is a member of ${name}.`));

  // CREATE on a schema or the database would let it add tables, views or functions.
  const creating = await client.query<{ place: string }>(
    `SELECT 'schema ' || nspname AS place FROM pg_namespace
     WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege($1, oid, 'CREATE')
     UNION ALL SELECT 'the database' WHERE has_database_privilege($1, current_database(), 'CREATE')`,
    [role],
  );
  problems.push(...creating.rows.map(({ place }) => `${role} can create things in ${place}.`));

  // has_table_privilege also counts rights given to everyone (PUBLIC) and an owner's own rights.
  const tables = await client.query<{ name: string; privileges: string[] }>(
    `WITH tables AS (
       SELECT t.oid, n.nspname || '.' || t.relname AS name
       FROM pg_class AS t JOIN pg_namespace AS n ON n.oid = t.relnamespace
       WHERE t.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
     ), rights AS (
       SELECT t.name, p.name AS privilege FROM tables AS t
       CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS p(name)
       WHERE has_table_privilege($1, t.oid, p.name)
       UNION ALL
       -- A right on single columns doesn't count as a right on the table.
       SELECT t.name, p.name || '(' || a.attname || ')' FROM tables AS t
       JOIN pg_attribute AS a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
       CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS p(name)
       WHERE has_column_privilege($1, t.oid, a.attnum, p.name) AND NOT has_table_privilege($1, t.oid, p.name)
     )
     SELECT name, array_agg(privilege ORDER BY privilege) AS privileges FROM rights GROUP BY name`,
    [role],
  );
  const actual = new Map(tables.rows.map(({ name, privileges }) => [name, privileges.join(", ")]));
  for (const name of new Set([...Object.keys(grants), ...actual.keys()])) {
    const should = grants[name]?.join(", ") ?? "nothing";
    const can = actual.get(name) ?? "nothing";
    if (can !== should) problems.push(`${name}: ${role} has ${can}, but should have ${should}.`);
  }
  problems.push(...(await findWaysAround(client, role)));
  return { canLogin, problems };
}

/**
 * Gives the role a new random password and returns it, so that the caller can save
 * it in a file git ignores. Never print it. Neon keeps recent SQL in its query
 * statistics, this password included, but only the owner can read those, and the
 * owner can replace the password anyway.
 */
export async function setNewPassword(client: Client, role = CONNECTOR): Promise<string> {
  // Only letters, digits, - and _, which mean nothing special in an address, JSON or a terminal.
  const password = `${randomBytes(32).toString("base64url")}-Aa1_`;
  await client.query(`ALTER ROLE ${escapeIdentifier(role)} WITH PASSWORD ${escapeLiteral(password)}`);
  return password;
}

/** The owner's address of a branch, turned into the connector's. */
export function connectorAddress(ownerAddress: string, password: string): string {
  const address = new URL(ownerAddress);
  address.username = CONNECTOR;
  address.password = password;
  return address.href;
}

/** Sets one NAME=value line in the text of an env file, and leaves every other line alone. */
export function withEnvLine(text: string, name: string, value: string): string {
  const others = text.split(/\r?\n/).filter((line) => !line.startsWith(`${name}=`));
  while (others.at(-1) === "") others.pop();
  return [...others, `${name}="${value}"`, ""].join("\n");
}

/** What `cf hyperdrive create` needs. Caching is off because the cache can't see which company a query ran for. */
export function hyperdriveRequest(ownerAddress: string, password: string, name = "learn-mcp-step-07"): string {
  const { hostname, port, pathname } = new URL(ownerAddress);
  const origin = { scheme: "postgres", host: hostname, port: Number(port || 5432), database: pathname.slice(1), user: CONNECTOR, password };
  return `${JSON.stringify({ name, origin, caching: { disabled: true } }, null, 2)}\n`;
}

/** The ID in cloudflare.config.ts until this step has its own Hyperdrive config. */
const NO_HYPERDRIVE = "0".repeat(32);

/**
 * Whether this binding already has a Hyperdrive config, which then holds the role's
 * password. If the binding can't be found, the answer is yes: that changes nothing.
 */
export function hasHyperdrive(configText: string, binding: string): boolean {
  const id = new RegExp(`\\b${binding}: bindings\\.hyperdrive\\(\\{\\s*id: "([0-9a-f]+)"`).exec(configText)?.[1];
  return id !== NO_HYPERDRIVE;
}

/** Lets the role sign in, but only once it has exactly the rights it should have. */
export async function allowLogin(client: Client, role = CONNECTOR, grants = CONNECTOR_GRANTS): Promise<void> {
  const { problems } = await inspectRole(client, role, grants);
  if (problems.length) throw new Error(`Stopped, ${role} still can't sign in:\n- ${problems.join("\n- ")}`);
  await client.query(`ALTER ROLE ${escapeIdentifier(role)} LOGIN`);
}
