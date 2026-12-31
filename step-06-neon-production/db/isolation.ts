import type { Client } from "pg";

const RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

/**
 * Looks at every table with an org_id, new ones included, and returns what is
 * missing from its protection. The list of tables comes from Postgres, so a table
 * that someone forgot can't be left out of the check as well.
 */
export async function inspectIsolation(client: Client): Promise<string[]> {
  const { rows } = await client.query<{
    name: string;
    enabled: boolean;
    forced: boolean;
    policies: { command: string; permissive: boolean; everyone: boolean; using: string | null; check: string | null }[];
    truncaters: string[];
  }>(
    `SELECT n.nspname || '.' || t.relname AS name, t.relrowsecurity AS enabled, t.relforcerowsecurity AS forced,
       (SELECT coalesce(json_agg(json_build_object('command', p.polcmd, 'permissive', p.polpermissive, 'everyone', p.polroles = '{0}',
          'using', pg_get_expr(p.polqual, t.oid), 'check', pg_get_expr(p.polwithcheck, t.oid))), '[]')
        FROM pg_policy AS p WHERE p.polrelid = t.oid) AS policies,
       (SELECT coalesce(json_agg(CASE a.grantee WHEN 0 THEN 'everyone' ELSE a.grantee::regrole::text END), '[]')
        FROM aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) AS a WHERE a.privilege_type = 'TRUNCATE') AS truncaters
     FROM pg_class AS t JOIN pg_namespace AS n ON n.oid = t.relnamespace
     JOIN pg_attribute AS c ON c.attrelid = t.oid AND c.attname = 'org_id' AND NOT c.attisdropped
     WHERE t.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' ORDER BY 1`,
  );
  if (!rows.length) return ["There are no tables with an org_id. Run the migrations first."];
  return rows.flatMap(({ name, enabled, forced, policies, truncaters }) => {
    const problems: string[] = [];
    if (!enabled) problems.push(`${name}: row-level security is off.`);
    if (!forced) problems.push(`${name}: row-level security isn't forced on the owner.`);
    // Policies add up: with a second one, a row is allowed if either says yes.
    const [policy] = policies;
    if (policies.length !== 1 || !policy) problems.push(`${name}: has ${policies.length} policies, but should have one.`);
    else if (policy.command !== "*" || !policy.permissive || !policy.everyone) {
      problems.push(`${name}: its policy doesn't cover every command and every role.`);
    } else {
      if (policy.using !== RULE) problems.push(`${name}: USING is ${policy.using}.`);
      if (policy.check !== RULE) problems.push(`${name}: WITH CHECK is ${policy.check}.`);
    }
    for (const role of truncaters) problems.push(`${name}: ${role} may TRUNCATE it.`);
    return problems;
  });
}

/** Things in the database that would show a role rows past the policies. */
export async function findWaysAround(client: Client, role: string): Promise<string[]> {
  const { rows } = await client.query<{ problem: string }>(
    `-- A SECURITY DEFINER function runs with its owner's rights, not the caller's.
     SELECT f.oid::regprocedure || ' is SECURITY DEFINER, and ' || $1 || ' may call it.' AS problem
     FROM pg_proc AS f JOIN pg_namespace AS n ON n.oid = f.pronamespace
     WHERE f.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND has_schema_privilege($1, n.oid, 'USAGE') AND has_function_privilege($1, f.oid, 'EXECUTE')
     UNION ALL
     -- A view reads its tables as the view's owner, unless it is security_invoker. A
     -- materialized view is a copy of the rows, and can't have policies at all.
     SELECT v.oid::regclass || CASE v.relkind WHEN 'm' THEN ' is a materialized view, and ' ELSE ' is a view without security_invoker, and ' END
       || $1 || ' may read it.'
     FROM pg_class AS v JOIN pg_namespace AS n ON n.oid = v.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_schema_privilege($1, n.oid, 'USAGE')
       AND has_table_privilege($1, v.oid, 'SELECT')
       AND (v.relkind = 'm' OR (v.relkind = 'v' AND NOT coalesce(
         (SELECT option_value::boolean FROM pg_options_to_table(v.reloptions) WHERE option_name = 'security_invoker'), false)))`,
    [role],
  );
  return rows.map((r) => r.problem);
}
