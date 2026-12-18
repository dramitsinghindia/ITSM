-- =============================================================================
-- 0003: least-privilege application role
--
-- The API and workers connect as itsm_app (NOSUPERUSER, NOBYPASSRLS, owns
-- nothing), so the row-level security policies from 0001 actually bind.
-- 0001 granted and protected the tables that existed then; this covers the
-- tables added by 0002 and adds a guard so new tenant tables cannot ship
-- without RLS.
-- =============================================================================

-- Tenant-scoped tables from 0002: same isolation policy as every other tenant table.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['in_app_notification', 'notification_log', 'retention_policy'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO itsm_app
                        USING (tenant_id = app.tenant_id()) WITH CHECK (tenant_id = app.tenant_id())', t);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO itsm_app', t);
  END LOOP;
END $$;

-- Feature flags: global rows (tenant_id IS NULL) are readable by every tenant; read-only for the app.
ALTER TABLE feature_flag ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_flag FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS feature_flag_read ON feature_flag;
CREATE POLICY feature_flag_read ON feature_flag FOR SELECT TO itsm_app
  USING (tenant_id IS NULL OR tenant_id = app.tenant_id());
GRANT SELECT ON feature_flag TO itsm_app;

-- Tenants: the app may read and rename/configure only its own tenant. Creating
-- and deleting tenants is a platform operation run with a separate role.
GRANT UPDATE (name, settings) ON tenant TO itsm_app;
DROP POLICY IF EXISTS tenant_self_update ON tenant;
CREATE POLICY tenant_self_update ON tenant FOR UPDATE TO itsm_app
  USING (id = app.tenant_id()) WITH CHECK (id = app.tenant_id());

-- Refresh tokens are looked up before a tenant context exists (by user id and
-- token hash), so this table is not tenant-scoped; the app may only manage rows.
REVOKE ALL ON refresh_token FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON refresh_token TO itsm_app;

-- Identity columns / sequences used by app inserts.
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO itsm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO itsm_app;
-- Tables are deliberately NOT granted by default: each new table must choose
-- its grants and RLS policy explicitly (enforced by app.assert_tenant_rls).

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO itsm_app, itsm_worker;

-- Guard: every table with a tenant_id column (except the audit internals) must
-- have RLS enabled and forced. The migration runner calls this after each run.
CREATE OR REPLACE FUNCTION app.assert_tenant_rls() RETURNS void LANGUAGE plpgsql AS $$
DECLARE missing text;
BEGIN
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO missing
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND c.relname NOT IN ('audit_log', 'audit_chain_head')
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant tables without forced row-level security: %', missing;
  END IF;
END $$;

SELECT app.assert_tenant_rls();
