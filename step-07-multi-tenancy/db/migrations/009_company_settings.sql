-- Each company's own settings, one row per company, in that company's own database.
-- A company without a row has the defaults below (the server uses the same ones).
-- Workers KV holds a quick copy, but this table is the truth.
CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY CONSTRAINT org_id_not_empty CHECK (org_id <> ''),
  currency                text NOT NULL DEFAULT 'NOK' CHECK (currency IN ('NOK', 'SEK', 'DKK', 'EUR', 'USD', 'GBP')),
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- null means that the company has no threshold
  sales_threshold         numeric(12, 2) CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

INSERT INTO company_settings (org_id) VALUES ('demo-mn-regnskap');

-- The same protection as every other table with an org_id (see 007_row_level_security.sql).
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON company_settings FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- No DELETE: the server never removes settings.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;
