import { randomBytes } from "node:crypto";
import { type Client, escapeIdentifier, escapeLiteral } from "pg";

/** The role the server connects as. db/migrations/005_connector_role.sql creates it. */
export const CONNECTOR = "stockroom_connector";

/** Everything the connector may do, table by table. Anything more or less is a problem. */
export const CONNECTOR_GRANTS: Record<string, string[]> = {
  "public.categories": ["SELECT"],
  "public.customers": ["SELECT"],
  "public.order_items": ["INSERT", "SELECT"],
  "public.orders": ["INSERT", "SELECT"],
  "public.products": ["SELECT"],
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
    `SELECT n.nspname || '.' || t.relname AS name, array_agg(p.name ORDER BY p.name) AS privileges
     FROM pg_class AS t JOIN pg_namespace AS n ON n.oid = t.relnamespace
     CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS p(name)
     WHERE t.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
       AND has_table_privilege($1, t.oid, p.name)
     GROUP BY 1`,
    [role],
  );
  const actual = new Map(tables.rows.map(({ name, privileges }) => [name, privileges.join(", ")]));
  for (const name of new Set([...Object.keys(grants), ...actual.keys()])) {
    const should = grants[name]?.join(", ") ?? "nothing";
    const can = actual.get(name) ?? "nothing";
    if (can !== should) problems.push(`${name}: ${role} has ${can}, but should have ${should}.`);
  }
  return { canLogin, problems };
}

/**
 * Gives the role a random password that nobody ever sees. Neon only resets the
 * password of a role that has one, and a password written in SQL is kept in
 * Neon's query statistics, so the real one has to come from Neon's own reset.
 */
export async function setThrowawayPassword(client: Client, role = CONNECTOR): Promise<void> {
  const password = `${randomBytes(32).toString("base64url")}-Aa1!`;
  await client.query(`ALTER ROLE ${escapeIdentifier(role)} WITH PASSWORD ${escapeLiteral(password)}`);
}

/** Lets the role sign in, but only once it has exactly the rights it should have. */
export async function allowLogin(client: Client, role = CONNECTOR, grants = CONNECTOR_GRANTS): Promise<void> {
  const { problems } = await inspectRole(client, role, grants);
  if (problems.length) throw new Error(`Stopped, ${role} still can't sign in:\n- ${problems.join("\n- ")}`);
  await client.query(`ALTER ROLE ${escapeIdentifier(role)} LOGIN`);
}
