-- =============================================================================
-- 0006: policy-as-code language selector on automation rules
--
-- Phase 3 adds Rego / Cedar policy evaluation alongside the legacy JSON
-- condition format. Rules declare which interpreter should evaluate their
-- condition; existing rules default to 'json' and keep behaving exactly as
-- before.
-- =============================================================================

ALTER TABLE automation_rule
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'json';

ALTER TABLE automation_rule
  DROP CONSTRAINT IF EXISTS automation_rule_language_check;

ALTER TABLE automation_rule
  ADD CONSTRAINT automation_rule_language_check
  CHECK (language IN ('rego', 'cedar', 'json'));
