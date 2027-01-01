-- The role the server connects as. The owner role runs migrations; this one can
-- only read the sales and add orders, so a bug in a tool can't change the tables.
--
-- It is made here, in SQL, and not in the Neon console: a role made in the console
-- joins neon_superuser and gets BYPASSRLS, which skips every row-level security policy.
--
-- It has no password and can't sign in yet, because this file is public.
-- `npm run db:role` finishes the job on each branch.

-- Roles belong to the whole Postgres server, not to one database, so on a server
-- with several databases (our tests) it may be there already, or be made right now.
DO $$
BEGIN
  CREATE ROLE stockroom_connector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_connector;
-- Only for compare_designs. The other staging tables stay closed.
GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- For create_order. There is no UPDATE, DELETE or TRUNCATE on purpose: no tool needs them.
GRANT INSERT ON orders, order_items TO stockroom_connector;
