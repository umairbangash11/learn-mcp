-- Row-level security: Postgres itself hides every other company's rows, even from
-- a query that forgets its org_id filter.
--
-- The server says which company it works for once per transaction, with
-- set_config('app.tenant_id', ..., true). See forTenant in src/db/client.ts.
--
--   USING       which rows can be seen, changed or deleted
--   WITH CHECK  which rows can be written
--   true        in current_setting: no error when no company was set. The answer is
--               then null or '', which equals no company, so nothing is visible.
--   FORCE       the owner of the table has to follow the policy too
--
-- The policy is for every role, not only the connector: otherwise the forced owner
-- would have no policy at all, and its own scripts would see nothing.
--
-- On Neon the owner role has BYPASSRLS, which skips even a forced policy. That is
-- why the server signs in as stockroom_connector, which doesn't have it.
--
-- From here on, a migration that changes rows must set the company first, one
-- company at a time. A new table with an org_id needs these same lines:
-- `npm run db:role -- <branch> check` and the tests fail without them.
DO $$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ]::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      $policy$CREATE POLICY one_company ON %s
        USING (org_id = current_setting('app.tenant_id', true))
        WITH CHECK (org_id = current_setting('app.tenant_id', true))$policy$, business_table);

    -- After a transaction that set a company, the setting is '' on that connection, not
    -- null. A company with an empty ID would match it, so there can't be one.
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT org_id_not_empty CHECK (org_id <> %L)', business_table, '');

    -- TRUNCATE empties a table for every company, and policies don't apply to it.
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, stockroom_connector, CURRENT_USER', business_table);
  END LOOP;
END
$$;
