/**
 * Transactional-outbox relay.
 *
 * Every API replica runs this loop. Due events are claimed with a short lease
 * (FOR UPDATE SKIP LOCKED, then next_attempt_at pushed forward), so replicas
 * never work on the same event and an event claimed by a crashed process
 * becomes due again when its lease expires. Each consumer's success is
 * recorded in outbox_delivery; the event is published once all its consumers
 * have succeeded. Failures back off exponentially and park after MAX_ATTEMPTS.
 * When a consumer reports that the system it needs is offline, the event waits
 * (re-checked about every minute) without using up attempts.
 *
 * Runs as itsm_worker, whose only cross-tenant rights are on the outbox.
 */
import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient } from 'pg';
import { LoggerService } from '../common/logging/logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { EVENT_CONSUMERS, EventConsumer, MAX_ATTEMPTS, OutboxEvent, WAITING_PREFIX, backoffMs, shouldWait, waitMs } from './types';

const LEASE = '2 minutes';

interface ClaimedEvent extends OutboxEvent {
  delivered: string[];
}

@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new LoggerService(OutboxRelayService.name);
  private readonly enabled: boolean;
  private readonly batchSize: number;
  private readonly idleMs: number;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private lastBacklogCheck = 0;

  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Inject(EVENT_CONSUMERS) private readonly consumers: EventConsumer[],
    private readonly metrics: MetricsService,
    config: ConfigService,
  ) {
    this.enabled = config.get('OUTBOX_RELAY_ENABLED') !== 'false';
    this.batchSize = parseInt(config.get('OUTBOX_BATCH_SIZE') || '50', 10);
    this.idleMs = parseInt(config.get('OUTBOX_POLL_MS') || '1000', 10);
  }

  onApplicationBootstrap() {
    if (!this.enabled) {
      this.logger.warn('Outbox relay disabled (OUTBOX_RELAY_ENABLED=false)');
      return;
    }
    this.logger.log('Outbox relay started', { consumers: this.consumers.map((c) => c.name) });
    this.schedule(0);
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .then((claimed) => this.schedule(claimed >= this.batchSize ? 0 : this.idleMs))
        .catch((e) => {
          this.logger.warn('Outbox relay tick failed', { error: (e as Error).message });
          this.schedule(Math.max(this.idleMs, 5000));
        });
    }, ms);
  }

  /** Claims and processes one batch. Returns how many events were claimed. Exposed for tests. */
  async tick(): Promise<number> {
    const events = await this.asWorker((c) => this.claim(c));
    for (const event of events) {
      if (this.stopped) break;
      await this.process(event);
    }
    await this.reportBacklog();
    return events.length;
  }

  private async claim(client: PoolClient): Promise<ClaimedEvent[]> {
    const { rows } = await client.query(
      `UPDATE outbox_event o
          SET next_attempt_at = now() + $2::interval
        WHERE o.id IN (
          SELECT id FROM outbox_event
           WHERE published_at IS NULL AND dead_at IS NULL AND next_attempt_at <= now()
           ORDER BY created_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED)
        RETURNING o.id, o.tenant_id, o.event_type, o.entity_type, o.entity_id, o.payload, o.attempts, o.created_at,
                  ARRAY(SELECT d.consumer FROM outbox_delivery d WHERE d.event_id = o.id) AS delivered`,
      [this.batchSize, LEASE],
    );
    return rows
      .map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        type: r.event_type,
        entityType: r.entity_type,
        entityId: r.entity_id,
        payload: r.payload ?? {},
        attempts: r.attempts,
        createdAt: r.created_at,
        delivered: r.delivered ?? [],
      }))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  private async process(event: ClaimedEvent) {
    const pending = this.consumers.filter((c) => c.handles(event.type) && !event.delivered.includes(c.name));
    const errors: string[] = [];
    const causes: unknown[] = [];
    for (const consumer of pending) {
      try {
        await consumer.handle(event);
        await this.asWorker((c) =>
          c.query(`INSERT INTO outbox_delivery (event_id, consumer) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [event.id, consumer.name]),
        );
      } catch (e) {
        const message = (e as Error).message ?? String(e);
        errors.push(`${consumer.name}: ${message}`);
        causes.push(e);
        this.metrics.outboxFailures.inc({ consumer: consumer.name, event_type: event.type });
      }
    }

    if (errors.length === 0) {
      await this.asWorker((c) =>
        c.query(`UPDATE outbox_event SET published_at = now(), last_error = NULL WHERE id = $1`, [event.id]),
      );
      this.metrics.outboxPublished.inc({ event_type: event.type });
      this.metrics.outboxLag.observe((Date.now() - event.createdAt.getTime()) / 1000);
      return;
    }

    if (shouldWait(causes, event.createdAt)) {
      await this.asWorker((c) =>
        c.query(
          `UPDATE outbox_event
              SET last_error = $2, next_attempt_at = now() + ($3::int * interval '1 millisecond')
            WHERE id = $1`,
          [event.id, (WAITING_PREFIX + errors.join('; ')).slice(0, 2000), waitMs()],
        ),
      );
      this.logger.log('Outbox event waiting for an offline system', { eventId: event.id, type: event.type, errors });
      return;
    }

    const attempts = event.attempts + 1;
    const dead = attempts >= MAX_ATTEMPTS;
    await this.asWorker((c) =>
      c.query(
        `UPDATE outbox_event
            SET attempts = $2, last_error = $3,
                next_attempt_at = now() + ($4::int * interval '1 millisecond'),
                dead_at = CASE WHEN $5 THEN now() END
          WHERE id = $1`,
        [event.id, attempts, errors.join('; ').slice(0, 2000), backoffMs(attempts), dead],
      ),
    );
    if (dead) {
      this.metrics.outboxDead.inc({ event_type: event.type });
      this.logger.error('Outbox event parked after repeated failures', undefined, { eventId: event.id, type: event.type, errors });
    } else {
      this.logger.warn('Outbox event delivery failed; will retry', { eventId: event.id, type: event.type, attempts, errors });
    }
  }

  private async reportBacklog() {
    if (Date.now() - this.lastBacklogCheck < 15_000) return;
    this.lastBacklogCheck = Date.now();
    const { rows } = await this.asWorker((c) =>
      c.query(
        `SELECT count(*) FILTER (WHERE dead_at IS NULL)::int AS pending,
                count(*) FILTER (WHERE dead_at IS NULL AND last_error LIKE '${WAITING_PREFIX}%')::int AS waiting,
                count(*) FILTER (WHERE dead_at IS NOT NULL)::int AS dead,
                COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE dead_at IS NULL AND COALESCE(last_error, '') NOT LIKE '${WAITING_PREFIX}%')), 0)::float AS oldest
           FROM outbox_event WHERE published_at IS NULL`,
      ),
    );
    this.metrics.outboxBacklog.set({ state: 'pending' }, rows[0].pending);
    this.metrics.outboxBacklog.set({ state: 'waiting' }, rows[0].waiting);
    this.metrics.outboxBacklog.set({ state: 'dead' }, rows[0].dead);
    this.metrics.outboxOldestPending.set(rows[0].oldest);
  }

  private async asWorker<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE itsm_worker');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
