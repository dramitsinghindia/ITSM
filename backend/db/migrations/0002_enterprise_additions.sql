-- =============================================================================
-- ITSM Platform: Enterprise Additions
-- Adds: password auth, refresh tokens, notifications, feature flags, retention
-- Run after schema.sql and before seed.sql. Idempotent: safe to re-run against
-- an existing database to bring it up to date.
--
-- Note: app_user, ticket and tenant-scoped tables use composite primary keys
-- (tenant_id, id), so foreign keys from here must reference both columns.
-- =============================================================================

-- Password login for local (non-OIDC) accounts.
ALTER TABLE app_user ADD COLUMN IF NOT EXISTS password_hash TEXT;

-- Audited writes must never fail because the monthly partition job has not run.
CREATE TABLE IF NOT EXISTS audit_log_default PARTITION OF audit_log DEFAULT;

-- Refresh tokens for JWT rotation & revocation (bcrypt hash of the token).
CREATE TABLE IF NOT EXISTS refresh_token (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  device_info TEXT,
  ip_address INET
);
CREATE INDEX IF NOT EXISTS idx_refresh_token_user_id ON refresh_token(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_token_expires_at ON refresh_token(expires_at);

-- In-app notifications
CREATE TABLE IF NOT EXISTS in_app_notification (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  ticket_id UUID,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE SET NULL (ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_in_app_notification_user_id ON in_app_notification(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_in_app_notification_tenant_id ON in_app_notification(tenant_id, created_at DESC);

-- Notification log (audit of all outbound notifications)
CREATE TABLE IF NOT EXISTS notification_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  ticket_id UUID,
  user_id UUID,
  subject TEXT NOT NULL,
  channels JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending', -- pending, sent, partial, failed
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE SET NULL (ticket_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE SET NULL (user_id)
);
CREATE INDEX IF NOT EXISTS idx_notification_log_tenant_id ON notification_log(tenant_id, created_at DESC);

-- Feature flags for gradual rollout
CREATE TABLE IF NOT EXISTS feature_flag (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenant(id) ON DELETE CASCADE, -- NULL = global
  name VARCHAR(100) NOT NULL,
  description TEXT,
  enabled BOOLEAN NOT NULL DEFAULT false,
  rollout_percentage INTEGER NOT NULL DEFAULT 0 CHECK (rollout_percentage BETWEEN 0 AND 100),
  conditions JSONB NOT NULL DEFAULT '{}', -- user roles, groups, etc.
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- NULLs are distinct in a plain UNIQUE, so global flags need their own index.
CREATE UNIQUE INDEX IF NOT EXISTS feature_flag_tenant_name ON feature_flag (tenant_id, name) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS feature_flag_global_name ON feature_flag (name) WHERE tenant_id IS NULL;

INSERT INTO feature_flag (tenant_id, name, description, enabled, rollout_percentage, conditions) VALUES
  (NULL, 'ai_triage', 'AI-powered ticket triage', true, 100, '{}'),
  (NULL, 'ai_deflection', 'AI knowledge base deflection', true, 100, '{}'),
  (NULL, 'sla_engine', 'SLA clock engine', true, 100, '{}'),
  (NULL, 'notifications', 'Email/Slack/Teams notifications', false, 0, '{}'),
  (NULL, 'cmdb_sync', 'External CMDB sync connectors', false, 0, '{}')
ON CONFLICT DO NOTHING;

-- Data retention policies per tenant (rows are seeded in seed.sql, once the tenant exists)
CREATE TABLE IF NOT EXISTS retention_policy (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  table_name VARCHAR(100) NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 90,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, table_name)
);

CREATE INDEX IF NOT EXISTS idx_app_user_email ON app_user(lower(email));
