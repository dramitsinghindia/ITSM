-- =============================================================================
-- 0004: outbox relay
--
-- Events are written to outbox_event in the same transaction as the change
-- that caused them. A relay (running as itsm_worker) claims due events with a
-- lease, runs each consumer at most once to success, and marks the event
-- published. Failures back off exponentially; after too many attempts the
-- event is parked (dead_at) for an operator instead of blocking the queue.
-- =============================================================================

ALTER TABLE outbox_event
  ADD COLUMN IF NOT EXISTS attempts        integer     NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_error      text,
  ADD COLUMN IF NOT EXISTS dead_at         timestamptz;

DROP INDEX IF EXISTS outbox_unpublished_idx;
CREATE INDEX IF NOT EXISTS outbox_due_idx ON outbox_event (next_attempt_at, created_at)
  WHERE published_at IS NULL AND dead_at IS NULL;
CREATE INDEX IF NOT EXISTS outbox_dead_idx ON outbox_event (dead_at) WHERE dead_at IS NOT NULL;

-- One row per (event, consumer) that has succeeded: a retry after a partial
-- failure only re-runs the consumers that have not delivered yet.
CREATE TABLE IF NOT EXISTS outbox_delivery (
  event_id     uuid NOT NULL REFERENCES outbox_event (id) ON DELETE CASCADE,
  consumer     text NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, consumer)
);
REVOKE ALL ON outbox_delivery FROM PUBLIC;
GRANT SELECT, INSERT ON outbox_delivery TO itsm_worker;
GRANT SELECT, UPDATE ON outbox_event TO itsm_worker;

-- In-app notifications created from an event are idempotent per recipient.
ALTER TABLE in_app_notification ADD COLUMN IF NOT EXISTS event_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS in_app_notification_event_user
  ON in_app_notification (event_id, user_id) WHERE event_id IS NOT NULL;

ALTER TABLE notification_log ADD COLUMN IF NOT EXISTS event_id uuid;
CREATE INDEX IF NOT EXISTS notification_log_event_idx ON notification_log (event_id) WHERE event_id IS NOT NULL;
