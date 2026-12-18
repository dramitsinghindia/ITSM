/**
 * NestJS + BullMQ + pg wiring for the SLA engine.
 * Requires: @nestjs/common, @nestjs/bullmq, bullmq, pg.
 */
import { Inject, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Pool, PoolClient } from 'pg';
import { BusinessCalendar, Weekday, WorkInterval } from './business-calendar';
import { CalendarRepo, Db, SlaService, TimerJob, TimerQueue, Tx } from './sla.service';
import { SlaController } from './sla.controller';

export const SLA_QUEUE = 'sla-timers';

@Injectable()
export class PgDb implements Db {
  constructor(@Inject('PG_POOL') private readonly pool: Pool) {}

  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(fn, [
      ["SELECT set_config('app.tenant_id', $1, true)", [tenantId]],
      // Workers act as the system actor with admin scope, but only inside this one tenant.
      ["SELECT set_config('app.actor_id', $1, true)", ['00000000-0000-0000-0000-000000000001']],
      ["SELECT set_config('app.roles', 'tenant_admin', true)", []],
    ]);
  }

  /** `itsm_worker` has a narrow cross-tenant SELECT policy on sla_instance only. */
  asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(fn, [['SET LOCAL ROLE itsm_worker', []]]);
  }

  private async run<T>(fn: (tx: Tx) => Promise<T>, setup: Array<[string, unknown[]]>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const [sql, params] of setup) await client.query(sql, params);
      const tx: Tx = { query: async (sql, params) => (await client.query(sql, params)).rows };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

@Injectable()
export class PgCalendarRepo implements CalendarRepo {
  async get(tx: Tx, calendarId: string): Promise<BusinessCalendar> {
    const [cal] = await tx.query<{ id: string; timezone: string; week: Record<string, WorkInterval[]> }>(
      'SELECT id, timezone, week FROM business_calendar WHERE id = $1',
      [calendarId],
    );
    if (!cal) throw new Error(`Calendar ${calendarId} not found`);
    const holidays = await tx.query<{ day: string }>(
      "SELECT to_char(day, 'YYYY-MM-DD') AS day FROM calendar_holiday WHERE calendar_id = $1",
      [calendarId],
    );
    return {
      id: cal.id,
      timezone: cal.timezone,
      week: cal.week as Partial<Record<Weekday, WorkInterval[]>>,
      holidays: new Set(holidays.map((h) => h.day)),
    };
  }
}

@Injectable()
export class BullTimerQueue implements TimerQueue {
  constructor(@InjectQueue(SLA_QUEUE) private readonly queue: Queue<TimerJob>) {}

  async schedule(jobId: string, job: TimerJob, runAt: number): Promise<void> {
    await this.queue.add(job.kind, job, {
      jobId,
      delay: Math.max(0, runAt - Date.now()),
      attempts: 5,
      backoff: { type: 'exponential', delay: 2_000 },
      removeOnComplete: { age: 3_600 },
      removeOnFail: { age: 7 * 86_400 },
    });
  }
}

@Processor(SLA_QUEUE, { concurrency: 20 })
export class SlaTimerProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly sla: SlaService,
    @InjectQueue(SLA_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler('sla-sweep', { every: 60_000 }, { name: 'sweep' });
  }

  async process(job: Job<TimerJob>): Promise<string> {
    if (job.name === 'sweep') return `requeued ${await this.sla.sweep()}`;
    const outcome = await this.sla.handleTimer(job.data);
    // Fired marginally before the business-time threshold (clock skew): retry.
    if (outcome === 'early') throw new Error('SLA timer fired early; retrying with backoff');
    return outcome;
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: SLA_QUEUE })],
  controllers: [SlaController],
  providers: [
    PgDb,
    PgCalendarRepo,
    BullTimerQueue,
    SlaTimerProcessor,
    {
      provide: SlaService,
      useFactory: (db: PgDb, queue: BullTimerQueue, calendars: PgCalendarRepo) => new SlaService(db, queue, calendars),
      inject: [PgDb, BullTimerQueue, PgCalendarRepo],
    },
  ],
  exports: [SlaService, PgDb],
})
export class SlaModule {}
