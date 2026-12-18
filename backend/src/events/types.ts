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
