-- =============================================================================
-- 0005: tenant-scoped audit chain head accessor
--
-- The WORM audit archival service needs the current chain head hash for a
-- tenant. Rather than granting the application role direct SELECT on
-- audit_chain_head (which only the SECURITY DEFINER audit trigger should
-- touch), expose a read-only SECURITY DEFINER function scoped to one tenant.
-- =============================================================================

CREATE OR REPLACE FUNCTION app.audit_chain_head(p_tenant uuid)
RETURNS TABLE (last_hash bytea, last_seq bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT h.last_hash, h.last_seq
    FROM audit_chain_head h
   WHERE h.tenant_id = p_tenant
$$;

GRANT EXECUTE ON FUNCTION app.audit_chain_head(uuid) TO itsm_app, itsm_worker;
