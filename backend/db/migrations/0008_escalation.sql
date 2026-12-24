-- =============================================================================
-- 0008: ticket escalation
--
--   escalation_policy  what should happen, per tenant (edited by admins)
--   escalation_run     one live escalation of one ticket; keeps a copy of the
--                      policy it started with, so edits never change it midway
--   escalation_event   history: every step, acknowledgement and hand-over
-- =============================================================================

CREATE TABLE IF NOT EXISTS escalation_policy (
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant (id) ON DELETE CASCADE,
  name           text NOT NULL,
  match          jsonb NOT NULL DEFAULT '{}',  -- same format as sla_policy.match; {} matches every ticket
  sort_order     integer NOT NULL DEFAULT 100, -- first match wins
  business_hours boolean NOT NULL DEFAULT false, -- count waiting time in the ticket's SLA calendar
  require_note   boolean NOT NULL DEFAULT false, -- acknowledging needs a written note
  steps          jsonb NOT NULL,
  fallback       jsonb NOT NULL,               -- tried in order when a step reaches nobody
  active         boolean NOT NULL DEFAULT true, -- replaced policies are kept, inactive
  version        integer NOT NULL DEFAULT 1,
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS escalation_run (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant (id) ON DELETE CASCADE,
  ticket_id       uuid NOT NULL,
  policy          jsonb NOT NULL,              -- the policy as it was when the run started
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'acknowledged', 'finished')),
  level           integer NOT NULL DEFAULT 0,  -- how many steps have fired
  metric          text,                        -- SLA clock that caused the latest step
  next_step       integer,                     -- index into policy.steps; -1 = reminder after a manual escalation
  next_step_at    timestamptz,
  last_fired_at   timestamptz,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS escalation_run_open ON escalation_run (tenant_id, ticket_id) WHERE status <> 'finished';
CREATE INDEX IF NOT EXISTS escalation_run_due ON escalation_run (next_step_at) WHERE status = 'active' AND next_step_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS escalation_event (
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  run_id     uuid NOT NULL,
  ticket_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('step', 'manual', 'reminder', 'acknowledged', 'finished')),
  step_key   text NOT NULL,                    -- unique per run: a step can never fire twice
  summary    text NOT NULL,
  note       text,
  actor_id   uuid,                             -- NULL = automatic
  recipients uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_id, step_key),
  FOREIGN KEY (tenant_id, run_id) REFERENCES escalation_run (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS escalation_event_ticket ON escalation_event (tenant_id, ticket_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['escalation_policy', 'escalation_run', 'escalation_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO itsm_app
                      USING (tenant_id = app.tenant_id()) WITH CHECK (tenant_id = app.tenant_id())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON escalation_policy, escalation_run TO itsm_app;
GRANT SELECT, INSERT ON escalation_event TO itsm_app;  -- history is append-only

-- The timer finds due steps across tenants as itsm_worker, and nothing more.
DROP POLICY IF EXISTS escalation_due ON escalation_run;
CREATE POLICY escalation_due ON escalation_run FOR SELECT TO itsm_worker USING (status = 'active' AND next_step_at IS NOT NULL);
GRANT SELECT ON escalation_run TO itsm_worker;

DROP TRIGGER IF EXISTS audit ON escalation_policy;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON escalation_policy FOR EACH ROW EXECUTE FUNCTION app.audit_row('id');
DROP TRIGGER IF EXISTS audit ON escalation_event;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON escalation_event FOR EACH ROW EXECUTE FUNCTION app.audit_row('id');
