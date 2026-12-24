/** A row of outbox_event, as claimed by the relay. */
export interface OutboxEvent {
  id: string;
  tenantId: string;
  type: string;
  entityType: string;
  entityId: string;
  payload: Record<string, any>;
  attempts: number;
  createdAt: Date;
}

/**
 * Something that reacts to events. A consumer must be safe to run more than
 * once for the same event (delivery is at-least-once): the relay records each
 * consumer's success, so after a partial failure only the failed consumers run
 * again, but a crash between "done" and "recorded" repeats one.
 */
export interface EventConsumer {
  /** Stable name; recorded in outbox_delivery. Never rename a live consumer. */
  readonly name: string;
  handles(type: string): boolean;
  handle(event: OutboxEvent): Promise<void>;
}

export const EVENT_CONSUMERS = 'EVENT_CONSUMERS';

export const MAX_ATTEMPTS = 10;

/** Delay before retry n (1-based): 10s, 20s, 40s ... capped at one hour, with jitter. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(10_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
  return Math.round(base * (0.8 + random() * 0.4));
}

/**
 * Thrown by a consumer when the system it talks to is offline (as opposed to
 * rejecting the request). The relay then keeps the event waiting without using
 * up its attempts, so an outage of any length up to MAX_WAIT_MS loses nothing.
 */
export class DependencyUnavailableError extends Error {
  constructor(readonly dependency: string, reason: string) {
    super(`${dependency} unavailable: ${reason}`);
    this.name = 'DependencyUnavailableError';
  }
}

/** last_error prefix of events waiting for an outside system; used to count them. */
export const WAITING_PREFIX = 'waiting: ';

/** After a week of waiting an event falls back to normal retries, and is then parked. */
export const MAX_WAIT_MS = 7 * 24 * 3_600_000;

/** How long to wait before checking an offline system again: about a minute, with jitter. */
export function waitMs(random: () => number = Math.random): number {
  return Math.round(60_000 * (0.8 + random() * 0.4));
}

/** An event waits only if every failure was an outage and it has not waited too long. */
export function shouldWait(errors: unknown[], createdAt: Date, now = Date.now()): boolean {
  return errors.length > 0 && errors.every((e) => e instanceof DependencyUnavailableError) && now - createdAt.getTime() < MAX_WAIT_MS;
}
