-- =============================================================================
-- ITSM platform: core PostgreSQL schema
-- PostgreSQL 16+, pgvector 0.8+. Run as the migration role (itsm_owner).
-- The application connects as itsm_app, which owns nothing and cannot bypass RLS.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS vector;      -- pgvector
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- uuid equality inside GiST indexes
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- fuzzy title search

-- ----------------------------------------------------------------- roles ----
-- itsm_owner : owns objects, runs migrations. Never used by the application.
-- itsm_app   : API and workers. NOBYPASSRLS, not an owner, so every policy binds.
-- itsm_worker: assumed with SET LOCAL ROLE for the few cross-tenant sweeps.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'itsm_app') THEN
    CREATE ROLE itsm_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'itsm_worker') THEN
    CREATE ROLE itsm_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT itsm_worker TO itsm_app;

CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE ON SCHEMA app TO itsm_app, itsm_worker;

-- ------------------------------------------------- request context (GUCs) ----
-- Set per transaction by the API guard / worker wrapper:
--   SELECT set_config('app.tenant_id', $1, true),  set_config('app.actor_id', $2, true),
--          set_config('app.roles', $3, true),      set_config('app.client_ip', $4, true);
-- Unset context yields NULL, and "tenant_id = NULL" is never true: fail closed.

CREATE FUNCTION app.tenant_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.actor_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid $$;

CREATE FUNCTION app.has_role(role text) RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT role = ANY (string_to_array(COALESCE(current_setting('app.roles', true), ''), ',')) $$;

CREATE FUNCTION app.is_staff() RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT app.has_role('tier1_agent') OR app.has_role('tier2_specialist')
       OR app.has_role('change_manager') OR app.has_role('tenant_admin') $$;

CREATE FUNCTION app.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ------------------------------------------------------- tenancy and people --

CREATE TABLE tenant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
  name          text NOT NULL,
  oidc_issuer   text,
  oidc_client_id text,
  settings      jsonb NOT NULL DEFAULT '{}',   -- ai.autoApply, cluster thresholds, etc.
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE user_role AS ENUM ('end_user', 'tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin');

CREATE TABLE app_user (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  email         text NOT NULL,
  display_name  text NOT NULL,
  oidc_subject  text,
  manager_id    uuid,
  department    text,
  timezone      text NOT NULL DEFAULT 'UTC',
  roles         user_role[] NOT NULL DEFAULT '{end_user}',
  attributes    jsonb NOT NULL DEFAULT '{}',   -- ABAC: clearance, region, cost centre
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email),
  UNIQUE (tenant_id, oidc_subject),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES app_user (tenant_id, id)
);

CREATE TABLE assignment_group (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  name          text NOT NULL,
  tier          smallint NOT NULL DEFAULT 1,
  escalation_group_id uuid,
  chat_channel  text,                          -- Slack / Teams channel for notifications
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, escalation_group_id) REFERENCES assignment_group (tenant_id, id)
);

CREATE TABLE group_member (
  tenant_id     uuid NOT NULL,
  group_id      uuid NOT NULL,
  user_id       uuid NOT NULL,
  PRIMARY KEY (tenant_id, group_id, user_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES assignment_group (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id)  REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);

-- ----------------------------------------------------------------- tickets --

CREATE TYPE ticket_type AS ENUM ('incident', 'request', 'problem', 'change');

-- Per-tenant, per-type gapless-enough counters: INC-000123, CHG-000045.
CREATE TABLE ticket_counter (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  type      ticket_type NOT NULL,
  last_no   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, type)
);

-- Tenant-configurable Urgency x Impact matrix. Missing cells fall back to impact + urgency - 1.
CREATE TABLE priority_matrix (
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  impact    smallint NOT NULL CHECK (impact BETWEEN 1 AND 3),   -- 1 = enterprise, 3 = single user
  urgency   smallint NOT NULL CHECK (urgency BETWEEN 1 AND 3),  -- 1 = work stopped, 3 = inconvenience
  priority  smallint NOT NULL CHECK (priority BETWEEN 1 AND 5),
  PRIMARY KEY (tenant_id, impact, urgency)
);

CREATE TABLE ticket (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  number        text NOT NULL,
  type          ticket_type NOT NULL,
  status        text NOT NULL,                 -- validated by the state machine per type
  title         text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  description   text NOT NULL DEFAULT '',
  category      text,
  impact        smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 3),
  urgency       smallint NOT NULL DEFAULT 3 CHECK (urgency BETWEEN 1 AND 3),
  priority      smallint NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 5),
  requester_id  uuid NOT NULL,
  assignment_group_id uuid,
  category_id   uuid,
  assignee_id   uuid,
  parent_id     uuid,                          -- child incident -> major incident, task -> request
  is_major      boolean NOT NULL DEFAULT false,
  channel       text NOT NULL DEFAULT 'portal' CHECK (channel IN ('portal','email','slack','teams','api','monitoring','phone')),
  sensitivity   text NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal','restricted')),  -- HR / security cases
  embedding     vector(1536),                  -- title + description, for triage and clustering
  ai_triage     jsonb,                         -- suggestion, confidence, evidence; never authoritative
  version       integer NOT NULL DEFAULT 1,    -- optimistic concurrency
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, requester_id)        REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id)         REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, assignment_group_id) REFERENCES assignment_group (tenant_id, id),
  -- (tenant_id, category_id) -> catalog_category is added after that table is created, below.
  FOREIGN KEY (tenant_id, parent_id)           REFERENCES ticket (tenant_id, id)
);

CREATE INDEX ticket_queue_idx   ON ticket (tenant_id, type, status, priority, created_at DESC);
CREATE INDEX ticket_group_idx   ON ticket (tenant_id, assignment_group_id, status) WHERE closed_at IS NULL;
CREATE INDEX ticket_category_idx ON ticket (tenant_id, category_id);
CREATE INDEX ticket_assignee_idx ON ticket (tenant_id, assignee_id) WHERE closed_at IS NULL;
CREATE INDEX ticket_parent_idx  ON ticket (tenant_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX ticket_title_trgm  ON ticket USING gin (title gin_trgm_ops);
CREATE INDEX ticket_embedding_hnsw ON ticket USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

CREATE FUNCTION app.ticket_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prefix text; n bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO ticket_counter AS c (tenant_id, type, last_no) VALUES (NEW.tenant_id, NEW.type, 1)
    ON CONFLICT (tenant_id, type) DO UPDATE SET last_no = c.last_no + 1
    RETURNING last_no INTO n;
    prefix := CASE NEW.type WHEN 'incident' THEN 'INC' WHEN 'request' THEN 'REQ' WHEN 'problem' THEN 'PRB' ELSE 'CHG' END;
    NEW.number := prefix || '-' || lpad(n::text, 6, '0');
  ELSE
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;

  IF TG_OP = 'INSERT' OR NEW.impact IS DISTINCT FROM OLD.impact OR NEW.urgency IS DISTINCT FROM OLD.urgency THEN
    SELECT m.priority INTO NEW.priority FROM priority_matrix m
     WHERE m.tenant_id = NEW.tenant_id AND m.impact = NEW.impact AND m.urgency = NEW.urgency;
    IF NOT FOUND THEN NEW.priority := NEW.impact + NEW.urgency - 1; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER ticket_before_write BEFORE INSERT OR UPDATE ON ticket
  FOR EACH ROW EXECUTE FUNCTION app.ticket_before_write();

CREATE TABLE ticket_comment (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  author_id   uuid,                            -- NULL for system / inbound email from unknown sender
  body        text NOT NULL,
  is_internal boolean NOT NULL DEFAULT false,  -- work notes: hidden from end users by policy
  source      text NOT NULL DEFAULT 'web',
  email_message_id text,                       -- RFC 5322 Message-ID, for reply threading
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, author_id) REFERENCES app_user (tenant_id, id)
);
CREATE INDEX ticket_comment_ticket_idx ON ticket_comment (tenant_id, ticket_id, created_at);
CREATE UNIQUE INDEX ticket_comment_msgid_idx ON ticket_comment (tenant_id, email_message_id) WHERE email_message_id IS NOT NULL;

CREATE TABLE attachment (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  comment_id  uuid,
  file_name   text NOT NULL,
  content_type text NOT NULL,
  size_bytes  bigint NOT NULL CHECK (size_bytes >= 0),
  storage_key text NOT NULL,                   -- s3://bucket/{tenant_id}/{ticket_id}/{id}
  sha256      bytea NOT NULL,
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE ticket_link (
  tenant_id   uuid NOT NULL,
  from_ticket_id uuid NOT NULL,
  to_ticket_id   uuid NOT NULL,
  link_type   text NOT NULL CHECK (link_type IN ('caused_by','caused_by_change','resolved_by_change','fixed_by','related','duplicate_of')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, from_ticket_id, to_ticket_id, link_type),
  FOREIGN KEY (tenant_id, from_ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, to_ticket_id)   REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  CHECK (from_ticket_id <> to_ticket_id)
);

-- ------------------------------------------------- type-specific extensions --

CREATE TABLE incident_detail (
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  dedupe_key  text,                            -- monitoring: "{source}:{alert fingerprint}"
  alert_count integer NOT NULL DEFAULT 0,
  resolution_code  text,
  resolution_notes text,
  resolved_at timestamptz,
  resolved_by uuid,
  PRIMARY KEY (tenant_id, ticket_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);
-- One open incident per alert fingerprint: repeat alerts increment alert_count instead.
CREATE UNIQUE INDEX incident_open_dedupe_idx ON incident_detail (tenant_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND resolved_at IS NULL;

CREATE TABLE catalog_category (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, parent_id uuid, sort_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES catalog_category (tenant_id, id)
);

ALTER TABLE ticket ADD CONSTRAINT ticket_category_fk
  FOREIGN KEY (tenant_id, category_id) REFERENCES catalog_category (tenant_id, id);

CREATE TABLE catalog_item (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  category_id   uuid NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  form_schema   jsonb NOT NULL,                -- JSON Schema (draft 2020-12): validated server-side with Ajv
  ui_schema     jsonb NOT NULL DEFAULT '{}',   -- field order, widgets, conditional visibility
  approval_chain jsonb NOT NULL DEFAULT '[]',  -- [{stage:1, role:"manager"}, {stage:2, role:"it_director", when:{...}}, {stage:3, role:"security"}]
  fulfillment_template jsonb NOT NULL DEFAULT '[]',  -- [{title, group_id, depends_on:[...]}]
  fulfillment_group_id uuid,
  active        boolean NOT NULL DEFAULT true,
  schema_version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES catalog_category (tenant_id, id),
  FOREIGN KEY (tenant_id, fulfillment_group_id) REFERENCES assignment_group (tenant_id, id)
);

CREATE TABLE request_detail (
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  catalog_item_id uuid NOT NULL,
  schema_version  integer NOT NULL,            -- the form version the answers were validated against
  form_data   jsonb NOT NULL,
  PRIMARY KEY (tenant_id, ticket_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, catalog_item_id) REFERENCES catalog_item (tenant_id, id)
);

CREATE TYPE approval_decision AS ENUM ('pending', 'approved', 'rejected', 'skipped');

-- Shared by service requests (manager -> IT director -> security) and changes (CAB).
CREATE TABLE approval (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  stage       smallint NOT NULL,               -- stages run in order; rows in one stage run in parallel
  approver_role text NOT NULL,                 -- manager | it_director | security | cab_member | ecab_member
  approver_id uuid,
  decision    approval_decision NOT NULL DEFAULT 'pending',
  comment     text,
  decided_at  timestamptz,
  decided_via text CHECK (decided_via IN ('web','slack','teams','email')),
  due_at      timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id)   REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, approver_id) REFERENCES app_user (tenant_id, id),
  CHECK ((decision = 'pending') = (decided_at IS NULL))
);
CREATE INDEX approval_pending_idx ON approval (tenant_id, approver_id) WHERE decision = 'pending';

CREATE TABLE fulfillment_task (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  title       text NOT NULL,
  status      text NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked','open','in_progress','done','cancelled')),
  assignment_group_id uuid,
  assignee_id uuid,
  depends_on  uuid[] NOT NULL DEFAULT '{}',
  sort_order  integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE problem_detail (
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  rca_method  text CHECK (rca_method IN ('five_whys','fishbone','fault_tree','kepner_tregoe','timeline')),
  rca_document jsonb NOT NULL DEFAULT '{}',    -- structured RCA: timeline, contributing factors, whys
  root_cause  text,
  workaround  text,
  PRIMARY KEY (tenant_id, ticket_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);

CREATE TYPE change_type AS ENUM ('standard', 'normal', 'emergency');

CREATE TABLE change_detail (
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  change_type change_type NOT NULL,
  standard_template_id uuid,                   -- pre-approved model for standard changes
  risk_score  integer CHECK (risk_score BETWEEN 0 AND 100),
  risk_level  text GENERATED ALWAYS AS (
                CASE WHEN risk_score IS NULL THEN NULL WHEN risk_score >= 70 THEN 'high'
                     WHEN risk_score >= 40 THEN 'medium' ELSE 'low' END) STORED,
  risk_factors jsonb NOT NULL DEFAULT '{}',    -- inputs and per-factor contribution, for the CAB
  planned_window tstzrange,
  implementation_plan text,
  backout_plan text,
  test_evidence text,
  actual_start timestamptz,
  actual_end  timestamptz,
  outcome     text CHECK (outcome IN ('successful','successful_with_issues','failed','backed_out')),
  pir_notes   text,                            -- post-implementation review
  PRIMARY KEY (tenant_id, ticket_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  CHECK (planned_window IS NULL OR NOT isempty(planned_window))
);
CREATE INDEX change_window_gist ON change_detail USING gist (tenant_id, planned_window);

-- Freeze / blackout periods that changes must not overlap without an override.
CREATE TABLE change_freeze (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL, period tstzrange NOT NULL, applies_to_ci_class uuid,
  PRIMARY KEY (tenant_id, id)
);

-- -------------------------------------------------------------------- CMDB --

CREATE TABLE ci_class (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL,                          -- server, database, application, laptop, saas, network_device
  parent_id uuid,
  attribute_schema jsonb NOT NULL DEFAULT '{}',-- JSON Schema for config_item.attributes
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES ci_class (tenant_id, id)
);

CREATE TABLE discovery_source (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  kind text NOT NULL CHECK (kind IN ('aws','azure','intune','jamf','manual','api')),
  name text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}',          -- account ids, regions, tag filters. No secrets.
  secret_ref text,                             -- pointer into the secrets manager
  schedule_cron text NOT NULL DEFAULT '0 */6 * * *',
  precedence smallint NOT NULL DEFAULT 100,    -- lower wins when two sources disagree on an attribute
  last_sync_at timestamptz, last_sync_status text,
  PRIMARY KEY (tenant_id, id)
);

CREATE TYPE ci_lifecycle AS ENUM ('planned','ordered','in_stock','deployed','maintenance','retired','disposed');

CREATE TABLE config_item (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  class_id    uuid NOT NULL,
  name        text NOT NULL,
  lifecycle   ci_lifecycle NOT NULL DEFAULT 'deployed',
  criticality smallint NOT NULL DEFAULT 3 CHECK (criticality BETWEEN 1 AND 4),  -- 1 = business critical
  environment text CHECK (environment IN ('production','staging','development','test')),
  owner_group_id uuid,
  assigned_user_id uuid,
  attributes  jsonb NOT NULL DEFAULT '{}',
  source_id   uuid,
  external_id text,                            -- ARN, Azure resource id, Intune device id, Jamf UDID
  serial_number text,
  purchased_at date, warranty_expires_at date, cost_cents bigint,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz,                   -- stale CIs are flagged, never auto-deleted
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, class_id)  REFERENCES ci_class (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES discovery_source (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_group_id)   REFERENCES assignment_group (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_user_id) REFERENCES app_user (tenant_id, id)
);
-- Idempotent upsert key for discovery connectors.
CREATE UNIQUE INDEX config_item_external_idx ON config_item (tenant_id, source_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX config_item_attr_gin ON config_item USING gin (attributes jsonb_path_ops);

CREATE TYPE ci_rel_type AS ENUM ('depends_on','runs_on','hosted_on','connects_to','member_of','backed_up_by');

-- Directed edge: source depends on / runs on target. Impact flows from target to source.
CREATE TABLE ci_relationship (
  tenant_id   uuid NOT NULL,
  source_ci_id uuid NOT NULL,
  target_ci_id uuid NOT NULL,
  rel_type    ci_rel_type NOT NULL,
  discovered  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, source_ci_id, target_ci_id, rel_type),
  FOREIGN KEY (tenant_id, source_ci_id) REFERENCES config_item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, target_ci_id) REFERENCES config_item (tenant_id, id) ON DELETE CASCADE,
  CHECK (source_ci_id <> target_ci_id)
);
CREATE INDEX ci_rel_target_idx ON ci_relationship (tenant_id, target_ci_id);

CREATE TABLE ticket_ci (
  tenant_id uuid NOT NULL, ticket_id uuid NOT NULL, ci_id uuid NOT NULL,
  role text NOT NULL DEFAULT 'affected' CHECK (role IN ('affected','cause','changed')),
  PRIMARY KEY (tenant_id, ticket_id, ci_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ci_id)     REFERENCES config_item (tenant_id, id)
);
CREATE INDEX ticket_ci_ci_idx ON ticket_ci (tenant_id, ci_id);

-- Blast radius: everything that directly or transitively depends on a CI.
-- SECURITY INVOKER, so RLS on config_item / ci_relationship still applies.
CREATE FUNCTION app.blast_radius(root uuid, max_depth integer DEFAULT 6)
RETURNS TABLE (ci_id uuid, depth integer, path uuid[], via ci_rel_type)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE walk AS (
    SELECT r.source_ci_id AS ci_id, 1 AS depth, ARRAY[root, r.source_ci_id] AS path, r.rel_type AS via
      FROM ci_relationship r
     WHERE r.target_ci_id = root AND r.rel_type IN ('depends_on','runs_on','hosted_on')
    UNION ALL
    SELECT r.source_ci_id, w.depth + 1, w.path || r.source_ci_id, r.rel_type
      FROM walk w
      JOIN ci_relationship r ON r.target_ci_id = w.ci_id
     WHERE r.rel_type IN ('depends_on','runs_on','hosted_on')
       AND w.depth < max_depth
       AND r.source_ci_id <> ALL (w.path)      -- cycle guard
  )
  SELECT DISTINCT ON (ci_id) ci_id, depth, path, via FROM walk ORDER BY ci_id, depth
$$;

-- ---------------------------------------------------------- knowledge base --

CREATE TYPE kb_status AS ENUM ('draft','in_review','published','retired');
CREATE TYPE kb_visibility AS ENUM ('public','internal','restricted');  -- end users | all agents | named groups

CREATE TABLE kb_article (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  title       text NOT NULL,
  status      kb_status NOT NULL DEFAULT 'draft',
  visibility  kb_visibility NOT NULL DEFAULT 'internal',
  visible_to_groups uuid[] NOT NULL DEFAULT '{}',
  category    text,
  current_version integer NOT NULL DEFAULT 0,
  owner_id    uuid,
  review_due_at date,
  view_count  bigint NOT NULL DEFAULT 0,
  helpful_count integer NOT NULL DEFAULT 0,
  unhelpful_count integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- Immutable history. Publishing bumps kb_article.current_version; nothing is edited in place.
CREATE TABLE kb_article_version (
  tenant_id   uuid NOT NULL,
  article_id  uuid NOT NULL,
  version     integer NOT NULL,
  title       text NOT NULL,
  body_json   jsonb NOT NULL,                  -- editor document (TipTap / ProseMirror)
  body_text   text NOT NULL,                   -- plain text for search and embedding
  change_note text,
  author_id   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, article_id, version),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id) ON DELETE CASCADE
);

-- Embeddings are per chunk (about 300 tokens, overlapping) of the published version only.
CREATE TABLE kb_chunk (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  article_id  uuid NOT NULL,
  version     integer NOT NULL,
  chunk_index integer NOT NULL,
  content     text NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  embedding   vector(1536) NOT NULL,
  embedding_model text NOT NULL,               -- re-embed when the model changes
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, article_id, version, chunk_index),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX kb_chunk_embedding_hnsw ON kb_chunk USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX kb_chunk_tsv_gin ON kb_chunk USING gin (tsv);

CREATE TABLE known_error (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  problem_ticket_id uuid NOT NULL,
  title text NOT NULL, symptoms text NOT NULL, workaround text NOT NULL,
  kb_article_id uuid,                          -- the published workaround
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','fix_scheduled','resolved')),
  published_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, problem_ticket_id) REFERENCES ticket (tenant_id, id),
  FOREIGN KEY (tenant_id, kb_article_id) REFERENCES kb_article (tenant_id, id)
);

-- One row per suggestion panel shown. Deflection rate = solved / shown.
CREATE TABLE deflection_event (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  session_id  uuid NOT NULL,                   -- one draft-ticket session in the portal
  user_id     uuid,
  query_text  text NOT NULL,
  article_ids uuid[] NOT NULL,
  top_similarity real,
  clicked_article_id uuid,
  outcome     text NOT NULL DEFAULT 'shown' CHECK (outcome IN ('shown','viewed','solved','ticket_created')),
  ticket_id   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX deflection_session_idx ON deflection_event (tenant_id, session_id);

-- --------------------------------------------------------------------- SLA --

CREATE TABLE business_calendar (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL,
  timezone text NOT NULL,                      -- IANA zone; validated by the API on save
  week jsonb NOT NULL,                         -- {"1":[{"start":"09:00","end":"17:00"}], ... } 0 = Sunday
  PRIMARY KEY (tenant_id, id), UNIQUE (id)
);

CREATE TABLE calendar_holiday (
  tenant_id uuid NOT NULL, calendar_id uuid NOT NULL, day date NOT NULL, name text NOT NULL,
  PRIMARY KEY (tenant_id, calendar_id, day),
  FOREIGN KEY (tenant_id, calendar_id) REFERENCES business_calendar (tenant_id, id) ON DELETE CASCADE
);

CREATE TYPE sla_metric AS ENUM ('response', 'resolution');
CREATE TYPE sla_state  AS ENUM ('running', 'paused', 'met', 'breached');

-- First matching policy (lowest sort_order) wins for each metric.
CREATE TABLE sla_policy (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  name text NOT NULL,
  ticket_type ticket_type NOT NULL,
  metric sla_metric NOT NULL,
  match jsonb NOT NULL DEFAULT '{}',           -- {"priority":[1,2], "category":"network"}; same DSL as rules
  target_minutes integer NOT NULL CHECK (target_minutes > 0),
  calendar_id uuid NOT NULL,
  warn_thresholds integer[] NOT NULL DEFAULT '{75,90}',
  sort_order integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, calendar_id) REFERENCES business_calendar (tenant_id, id)
);

CREATE TABLE sla_instance (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  policy_id   uuid NOT NULL,
  calendar_id uuid NOT NULL,
  metric      sla_metric NOT NULL,
  state       sla_state NOT NULL DEFAULT 'running',
  target_ms   bigint NOT NULL,
  elapsed_ms  bigint NOT NULL DEFAULT 0,       -- business time in completed running segments
  segment_started_at timestamptz,              -- start of the current running segment
  due_at      timestamptz,                     -- NULL while paused
  paused_at   timestamptz,
  breached    boolean NOT NULL DEFAULT false,
  warned_thresholds integer[] NOT NULL DEFAULT '{}',
  generation  integer NOT NULL DEFAULT 1,      -- invalidates timer jobs scheduled for an older state
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, ticket_id, metric),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, policy_id) REFERENCES sla_policy (tenant_id, id),
  CHECK ((state = 'running') = (segment_started_at IS NOT NULL AND due_at IS NOT NULL)),
  CHECK ((state = 'paused') = (paused_at IS NOT NULL))
);
CREATE INDEX sla_due_idx ON sla_instance (due_at) WHERE state = 'running' AND NOT breached;

-- ------------------------------------------------ automation and integration --

CREATE TABLE automation_rule (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  name        text NOT NULL,
  trigger_event text NOT NULL,                 -- ticket.created | ticket.updated | sla.warning | sla.breached | approval.decided | schedule
  condition   jsonb NOT NULL DEFAULT '{"all":[]}',
  actions     jsonb NOT NULL,                  -- [{type:"assign", group_id}, {type:"notify", channel:"slack", ...}]
  enabled     boolean NOT NULL DEFAULT true,
  run_order   integer NOT NULL DEFAULT 100,
  stop_processing boolean NOT NULL DEFAULT false,
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX automation_rule_trigger_idx ON automation_rule (tenant_id, trigger_event) WHERE enabled;

CREATE TABLE rule_execution (
  id bigint GENERATED ALWAYS AS IDENTITY, tenant_id uuid NOT NULL,
  rule_id uuid NOT NULL, event_id uuid NOT NULL,
  matched boolean NOT NULL, actions_run jsonb, error text, duration_ms integer,
  executed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, rule_id, event_id)        -- a redelivered event never runs a rule twice
);

-- Transactional outbox. Written in the same transaction as the state change.
CREATE TABLE outbox_event (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  event_type  text NOT NULL,
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  payload     jsonb NOT NULL,
  causation_depth smallint NOT NULL DEFAULT 0, -- rule-engine loop guard
  created_at  timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (id)
);
CREATE INDEX outbox_unpublished_idx ON outbox_event (created_at) WHERE published_at IS NULL;

-- Inbound webhook idempotency: provider delivery id, kept 7 days.
CREATE TABLE inbound_delivery (
  tenant_id uuid NOT NULL, provider text NOT NULL, delivery_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider, delivery_id)
);

CREATE TABLE webhook_endpoint (
  id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenant(id),
  url text NOT NULL CHECK (url ~ '^https://'),
  secret_ref text NOT NULL, event_types text[] NOT NULL,
  active boolean NOT NULL DEFAULT true, consecutive_failures integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id)
);

-- ---------------------------------------------------- immutable audit trail --

CREATE TABLE audit_log (
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id   uuid NOT NULL,
  actor_id    uuid,                            -- NULL only for migrations run outside a request
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
  old_value   jsonb,
  new_value   jsonb,
  changed_fields text[],
  ip_address  inet,
  request_id  text,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  prev_hash   bytea,
  row_hash    bytea NOT NULL,                  -- sha256(prev_hash || canonical row): tamper evidence
  PRIMARY KEY (occurred_at, seq)
) PARTITION BY RANGE (occurred_at);

-- Partitions are created monthly by a scheduled job (pg_partman or a worker).
CREATE TABLE audit_log_2026_11 PARTITION OF audit_log FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE audit_log_2026_12 PARTITION OF audit_log FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
-- Catch-all so audited writes never fail when the monthly partition job has not run yet.
CREATE TABLE audit_log_default PARTITION OF audit_log DEFAULT;
CREATE INDEX audit_entity_idx ON audit_log (tenant_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_actor_idx  ON audit_log (tenant_id, actor_id, occurred_at DESC);

-- Head of each tenant's hash chain. Only the audit function touches it.
CREATE TABLE audit_chain_head (
  tenant_id uuid PRIMARY KEY, last_hash bytea NOT NULL, last_seq bigint NOT NULL
);

-- Canonical hash input: fixed field order, jsonb text form, UTC timestamp to the microsecond.
CREATE FUNCTION app.audit_hash(prev bytea, tenant uuid, actor uuid, entity_type text, entity_id uuid,
                               action text, old_value jsonb, new_value jsonb, at timestamptz)
RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
  SELECT digest(
    COALESCE(prev, '\x'::bytea) || convert_to(
      concat_ws('|', tenant::text, COALESCE(actor::text, ''), entity_type, entity_id::text, action,
                COALESCE(old_value::text, ''), COALESCE(new_value::text, ''),
                to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')), 'UTF8'),
    'sha256')
$$;

CREATE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - 'embedding' - 'tsv' END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - 'embedding' - 'tsv' END;
  v_tenant uuid := COALESCE((v_new ->> 'tenant_id'), (v_old ->> 'tenant_id'))::uuid;
  v_entity uuid := COALESCE(v_new ->> TG_ARGV[0], v_old ->> TG_ARGV[0])::uuid;
  v_changed text[];
  v_prev bytea;
  v_hash bytea;
  v_seq bigint;
  v_at timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(n.key ORDER BY n.key) INTO v_changed
      FROM jsonb_each(v_new) n
     WHERE n.value IS DISTINCT FROM v_old -> n.key AND n.key NOT IN ('updated_at', 'version');
    IF v_changed IS NULL THEN RETURN NULL; END IF;        -- nothing meaningful changed
    -- Store only the changed fields: smaller rows, and no unrelated data copied into the log.
    SELECT jsonb_object_agg(k, v_old -> k), jsonb_object_agg(k, v_new -> k) INTO v_old, v_new FROM unnest(v_changed) k;
  END IF;

  -- Serialise appends per tenant so the chain has one well-defined order.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || v_tenant::text, 0));
  SELECT last_hash INTO v_prev FROM audit_chain_head WHERE tenant_id = v_tenant;

  v_hash := app.audit_hash(v_prev, v_tenant, app.actor_id(), TG_TABLE_NAME, v_entity, TG_OP, v_old, v_new, v_at);

  INSERT INTO audit_log (tenant_id, actor_id, entity_type, entity_id, action, old_value, new_value,
                         changed_fields, ip_address, request_id, occurred_at, prev_hash, row_hash)
  VALUES (v_tenant, app.actor_id(), TG_TABLE_NAME, v_entity, TG_OP, v_old, v_new, v_changed,
          NULLIF(current_setting('app.client_ip', true), '')::inet,
          NULLIF(current_setting('app.request_id', true), ''), v_at, v_prev, v_hash)
  RETURNING seq INTO v_seq;

  INSERT INTO audit_chain_head (tenant_id, last_hash, last_seq) VALUES (v_tenant, v_hash, v_seq)
  ON CONFLICT (tenant_id) DO UPDATE SET last_hash = EXCLUDED.last_hash, last_seq = EXCLUDED.last_seq;
  RETURN NULL;
END $$;

CREATE FUNCTION app.audit_immutable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_log is append-only (% blocked)', TG_OP USING ERRCODE = 'insufficient_privilege'; END $$;

CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_immutable();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_immutable();

-- Attach the audit trigger. Argument = the column holding the entity id.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('ticket','id'), ('ticket_comment','id'), ('incident_detail','ticket_id'), ('request_detail','ticket_id'),
    ('problem_detail','ticket_id'), ('change_detail','ticket_id'), ('approval','id'), ('fulfillment_task','id'),
    ('config_item','id'), ('kb_article','id'), ('known_error','id'), ('sla_policy','id'), ('sla_instance','id'),
    ('automation_rule','id'), ('app_user','id'), ('assignment_group','id'), ('catalog_item','id'),
    ('business_calendar','id'), ('webhook_endpoint','id'), ('discovery_source','id')
  ) AS x(tbl, key) LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION app.audit_row(%L)', t.tbl, t.key);
  END LOOP;
END $$;

-- ------------------------------------------------------ row-level security --

-- 1. Tenant isolation on every tenant-scoped table. FORCE applies it to the owner too.
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN pg_class k ON k.relname = c.table_name AND k.relnamespace = 'public'::regnamespace
     WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
       AND k.relkind IN ('r', 'p') AND NOT k.relispartition
       AND c.table_name NOT IN ('audit_log', 'audit_chain_head')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO itsm_app
                      USING (tenant_id = app.tenant_id()) WITH CHECK (tenant_id = app.tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO itsm_app', t);
  END LOOP;
END $$;

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenant FOR SELECT TO itsm_app USING (id = app.tenant_id());
GRANT SELECT ON tenant TO itsm_app;
-- Tenant provisioning is an operator action run as itsm_owner, never through the API role.
CREATE POLICY tenant_provision ON tenant FOR ALL TO itsm_owner USING (true) WITH CHECK (true);

-- 2. ABAC as RESTRICTIVE policies: ANDed with tenant isolation, so they can only narrow access.

-- End users see only their own tickets; restricted tickets need group membership or admin.
CREATE POLICY ticket_visibility ON ticket AS RESTRICTIVE FOR SELECT TO itsm_app USING (
  CASE
    WHEN app.has_role('tenant_admin') THEN true
    WHEN app.is_staff() THEN
      sensitivity = 'normal' OR EXISTS (
        SELECT 1 FROM group_member gm
         WHERE gm.tenant_id = ticket.tenant_id AND gm.group_id = ticket.assignment_group_id AND gm.user_id = app.actor_id())
    ELSE requester_id = app.actor_id()
  END
);

-- Work notes never reach end users.
CREATE POLICY comment_visibility ON ticket_comment AS RESTRICTIVE FOR SELECT TO itsm_app USING (
  NOT is_internal OR app.is_staff()
);

-- KB role-based visibility. kb_chunk inherits it through the article, so vector search cannot leak.
CREATE POLICY kb_visibility ON kb_article AS RESTRICTIVE FOR SELECT TO itsm_app USING (
  CASE visibility
    WHEN 'public'   THEN status = 'published' OR app.is_staff()
    WHEN 'internal' THEN app.is_staff()
    ELSE app.has_role('tenant_admin') OR EXISTS (
           SELECT 1 FROM group_member gm
            WHERE gm.tenant_id = kb_article.tenant_id AND gm.user_id = app.actor_id()
              AND gm.group_id = ANY (kb_article.visible_to_groups))
  END
);
CREATE POLICY kb_chunk_visibility ON kb_chunk AS RESTRICTIVE FOR SELECT TO itsm_app USING (
  EXISTS (SELECT 1 FROM kb_article a WHERE a.tenant_id = kb_chunk.tenant_id AND a.id = kb_chunk.article_id)
);

-- 3. Audit log: tenants read their own trail; nobody writes it directly.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_log FOR SELECT TO itsm_app
  USING (tenant_id = app.tenant_id() AND (app.has_role('tenant_admin') OR app.has_role('change_manager')));
GRANT SELECT ON audit_log TO itsm_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON audit_log, audit_chain_head FROM itsm_app, itsm_worker, PUBLIC;
-- app.audit_row() is SECURITY DEFINER and owned by itsm_owner, which has its own policy:
CREATE POLICY audit_append ON audit_log FOR INSERT TO itsm_owner WITH CHECK (true);
CREATE POLICY audit_owner_read ON audit_log FOR SELECT TO itsm_owner USING (true);  -- INSERT ... RETURNING, chain verification
-- Note: the triggers stop row changes through the parent table. Dropping or truncating a
-- partition is an owner-only DDL action; the nightly head-hash export to WORM storage is
-- what makes that detectable.

-- 4. The outbox relay and SLA sweeper read across tenants, on these two tables only.
ALTER TABLE outbox_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY outbox_relay ON outbox_event FOR ALL TO itsm_worker USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE ON outbox_event TO itsm_worker;
CREATE POLICY sla_sweep ON sla_instance FOR SELECT TO itsm_worker USING (state = 'running');
GRANT SELECT ON sla_instance, sla_policy TO itsm_worker;
CREATE POLICY sla_policy_sweep ON sla_policy FOR SELECT TO itsm_worker USING (true);

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO itsm_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO itsm_app, itsm_worker;

-- ---------------------------------------------------- audit verification ----
-- Recompute a tenant's chain. An edited row fails the hash check; a deleted or reordered
-- row breaks the link to its successor. Run nightly and export the head hash to WORM
-- storage (S3 Object Lock) so that truncating the tail is detectable too.
CREATE FUNCTION app.verify_audit_chain(p_tenant uuid) RETURNS TABLE (broken_at bigint, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.seq,
         CASE WHEN a.prev_hash IS DISTINCT FROM a.expected_prev THEN 'chain link broken' ELSE 'row content altered' END
    FROM (
      SELECT l.*, lag(l.row_hash) OVER (ORDER BY l.seq) AS expected_prev
        FROM audit_log l WHERE l.tenant_id = p_tenant
    ) a
   WHERE a.prev_hash IS DISTINCT FROM a.expected_prev
      OR a.row_hash <> app.audit_hash(a.prev_hash, a.tenant_id, a.actor_id, a.entity_type, a.entity_id,
                                      a.action, a.old_value, a.new_value, a.occurred_at)
   ORDER BY a.seq LIMIT 1
$$;
