-- The tier list: which database each company's sales are in. The server reads the
-- caller's own row on every request, always from the SHARED database. Every tenant
-- database gets this table, because all of them run the same migrations, but in a
-- dedicated database nobody reads it.
--
-- binding is the name of a Hyperdrive binding in cloudflare.config.ts, never an address.
-- A company without a row is refused. Guessing "shared" would show a dedicated
-- customer an empty company, and save its new orders in the wrong database.
CREATE TABLE tenants (
  org_id     text PRIMARY KEY CONSTRAINT org_id_not_empty CHECK (org_id <> ''),
  tier       text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'enterprise')),
  binding    text NOT NULL DEFAULT 'HYPERDRIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The shared tier means the shared database, and no other tier may use it.
  CONSTRAINT tier_matches_binding CHECK ((tier = 'shared') = (binding = 'HYPERDRIVE'))
);

-- A dedicated database belongs to one company.
CREATE UNIQUE INDEX one_company_per_dedicated_database ON tenants (binding) WHERE tier <> 'shared';

-- The made-up company whose sales are copied into new offices. Nobody can sign in to it.
INSERT INTO tenants (org_id) VALUES ('demo-mn-regnskap');

-- The same protection as every other table with an org_id (see 007_row_level_security.sql).
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON tenants FROM PUBLIC, stockroom_connector, CURRENT_USER;

GRANT SELECT ON tenants TO stockroom_connector;
-- Only the org_id column: the server can add a new office, which then gets the defaults
-- above, but it can never choose or change a tier. That is done with `npm run db:tier`.
GRANT INSERT (org_id) ON tenants TO stockroom_connector;
