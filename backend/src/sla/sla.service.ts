/**
 * SLA clock engine.
 *
 * State lives in PostgreSQL (`sla_instance`); Redis only holds wake-up calls.
 * Every timer job carries the `generation` it was scheduled for. Pausing,
 * resuming or retargeting a clock bumps the generation, so stale jobs become
 * no-ops without having to be found and removed.
 *
 * The service depends on three small ports (database, timer queue, clock) so
 * it can be unit-tested without Postgres or Redis. `sla.module.ts` wires them
 * to pg and BullMQ.
 */
import { BusinessCalendar, addBusinessMs, businessMsBetween } from './business-calendar';

// ---------------------------------------------------------------- ports ----

export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db {
  /** Runs `fn` in one transaction with `app.tenant_id` set, so RLS applies. */
  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs `fn` as the worker role that may read due clocks across tenants. */
  asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export interface TimerJob {
  tenantId: string;
  slaId: string;
  generation: number;
  kind: 'warn' | 'breach';
  /** Percent of target elapsed; 100 for a breach job. */
  threshold: number;
}

export interface TimerQueue {
  /** Schedule `job` to run at `runAt` (epoch ms). `jobId` makes it idempotent (BullMQ ids may not contain ':'). */
  schedule(jobId: string, job: TimerJob, runAt: number): Promise<void>;
}

export interface CalendarRepo {
  get(tx: Tx, calendarId: string): Promise<BusinessCalendar>;
}

export type Clock = () => number;

// ---------------------------------------------------------------- model ----

export type SlaState = 'running' | 'paused' | 'met' | 'breached';
export type SlaMetric = 'response' | 'resolution';

export interface SlaInstance {
  id: string;
  tenantId: string;
  ticketId: string;
  metric: SlaMetric;
  calendarId: string;
  state: SlaState;
  targetMs: number;
  /** Working time consumed in completed running segments. */
  elapsedMs: number;
  /** Start of the current running segment; null while paused or finished. */
  segmentStartedAt: number | null;
  dueAt: number | null;
  pausedAt: number | null;
  /** True once the breach has been recorded, even if work continues. */
  breached: boolean;
  warnedThresholds: number[];
  generation: number;
}

export interface SlaPolicy {
  id: string;
  calendarId: string;
  metric: SlaMetric;
  targetMinutes: number;
  /** Percent thresholds for proactive warnings, e.g. [75, 90]. */
  warnThresholds: number[];
}

/** A policy as stored, with the targeting rules used to pick it for a ticket. */
export interface SlaPolicyCandidate extends SlaPolicy {
  /** e.g. {"priority":[1,2], "category":"network"}; an empty object matches everything. */
  match: Record<string, unknown>;
  sortOrder: number;
}

/** The ticket fields a policy's `match` can test. */
export interface PolicyTarget {
  type: string;
  priority: number;
  impact: number;
  urgency: number;
  category: string | null;
  channel: string;
}

/**
 * Every key in `match` must hold: an array means "one of", anything else means
 * equality. Unknown keys never match, so a typo cannot silently widen a policy.
 */
export function policyMatches(match: Record<string, unknown>, target: PolicyTarget): boolean {
  return Object.entries(match ?? {}).every(([key, expected]) => {
    if (!(key in target)) return false;
    const actual = target[key as keyof PolicyTarget];
    return Array.isArray(expected) ? expected.includes(actual) : expected === actual;
  });
}

/** First matching policy (lowest sort order) for each metric. */
export function selectPolicies(candidates: SlaPolicyCandidate[], target: PolicyTarget): SlaPolicy[] {
  const chosen = new Map<SlaMetric, SlaPolicy>();
  for (const p of [...candidates].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!chosen.has(p.metric) && policyMatches(p.match, target)) {
      chosen.set(p.metric, { id: p.id, calendarId: p.calendarId, metric: p.metric, targetMinutes: p.targetMinutes, warnThresholds: p.warnThresholds });
    }
  }
  return [...chosen.values()];
}

/** Ticket statuses that stop the clock. */
export const PAUSING_STATUSES: ReadonlySet<string> = new Set(['pending_customer', 'pending_vendor']);

// ----------------------------------------------- pure state transitions ----

/** Working time consumed up to `now`. */
export function elapsedAt(sla: SlaInstance, cal: BusinessCalendar, now: number): number {
  if (sla.state !== 'running' || sla.segmentStartedAt === null) return sla.elapsedMs;
  return sla.elapsedMs + businessMsBetween(cal, sla.segmentStartedAt, now);
}

export function startClock(
  base: Pick<SlaInstance, 'id' | 'tenantId' | 'ticketId' | 'metric' | 'calendarId'>,
  targetMs: number,
  cal: BusinessCalendar,
  now: number,
): SlaInstance {
  return {
    ...base,
    state: 'running',
    targetMs,
    elapsedMs: 0,
    segmentStartedAt: now,
    dueAt: addBusinessMs(cal, now, targetMs),
    pausedAt: null,
    breached: false,
    warnedThresholds: [],
    generation: 1,
  };
}

export function pauseClock(sla: SlaInstance, cal: BusinessCalendar, now: number): SlaInstance {
  if (sla.state !== 'running') return sla;
  return {
    ...sla,
    state: 'paused',
    elapsedMs: elapsedAt(sla, cal, now),
    segmentStartedAt: null,
    dueAt: null,
    pausedAt: now,
    generation: sla.generation + 1,
  };
}

export function resumeClock(sla: SlaInstance, cal: BusinessCalendar, now: number): SlaInstance {
  if (sla.state !== 'paused') return sla;
  const remaining = Math.max(0, sla.targetMs - sla.elapsedMs);
  return {
    ...sla,
    state: 'running',
    segmentStartedAt: now,
    dueAt: addBusinessMs(cal, now, remaining),
    pausedAt: null,
    generation: sla.generation + 1,
  };
}

/** Priority changed: keep the time already spent, apply the new target. */
export function retargetClock(sla: SlaInstance, cal: BusinessCalendar, targetMs: number, now: number): SlaInstance {
  if (sla.state === 'met' || sla.state === 'breached') return sla;
  const elapsedMs = elapsedAt(sla, cal, now);
  const running = sla.state === 'running';
  return {
    ...sla,
    targetMs,
    elapsedMs,
    segmentStartedAt: running ? now : null,
    dueAt: running ? addBusinessMs(cal, now, Math.max(0, targetMs - elapsedMs)) : null,
    // Thresholds already passed under the new target are not announced again.
    warnedThresholds: sla.warnedThresholds.filter((t) => elapsedMs >= (targetMs * t) / 100),
    generation: sla.generation + 1,
  };
}

/** The measured event happened (first response sent, ticket resolved). */
export function completeClock(sla: SlaInstance, cal: BusinessCalendar, now: number): SlaInstance {
  if (sla.state === 'met' || sla.state === 'breached') return sla;
  const elapsedMs = elapsedAt(sla, cal, now);
  const breached = sla.breached || elapsedMs > sla.targetMs;
  return {
    ...sla,
    state: breached ? 'breached' : 'met',
    elapsedMs,
    segmentStartedAt: null,
    dueAt: null,
    pausedAt: null,
    breached,
    generation: sla.generation + 1,
  };
}

/** Instants at which each pending threshold (and the breach) falls due. */
export function timersFor(sla: SlaInstance, cal: BusinessCalendar, warnThresholds: number[]): Array<{ job: TimerJob; runAt: number }> {
  if (sla.state !== 'running' || sla.segmentStartedAt === null || sla.dueAt === null) return [];
  const base = { tenantId: sla.tenantId, slaId: sla.id, generation: sla.generation };
  const timers: Array<{ job: TimerJob; runAt: number }> = [];
  for (const threshold of warnThresholds) {
    if (sla.warnedThresholds.includes(threshold)) continue;
    const at = (sla.targetMs * threshold) / 100;
    if (at <= sla.elapsedMs) continue;
    timers.push({
      job: { ...base, kind: 'warn', threshold },
      runAt: addBusinessMs(cal, sla.segmentStartedAt, at - sla.elapsedMs),
    });
  }
  if (!sla.breached) timers.push({ job: { ...base, kind: 'breach', threshold: 100 }, runAt: sla.dueAt });
  return timers;
}

/** What the agent workspace shows for one clock. All instants are ISO-8601 UTC. */
export interface SlaView {
  metric: SlaMetric;
  state: SlaState;
  breached: boolean;
  dueAt: string | null;
  warnAt: { 75: string | null; 90: string | null };
  remainingMs: number;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function toView(sla: SlaInstance, cal: BusinessCalendar, now: number): SlaView {
  const elapsed = elapsedAt(sla, cal, now);
  const warnAt = (threshold: number): string | null => {
    if (sla.state !== 'running' || sla.segmentStartedAt === null) return null;
    const at = (sla.targetMs * threshold) / 100;
    if (at <= sla.elapsedMs) return null;
    return iso(addBusinessMs(cal, sla.segmentStartedAt, at - sla.elapsedMs));
  };
  return {
    metric: sla.metric,
    state: sla.state,
    breached: sla.breached || sla.state === 'breached',
    dueAt: iso(sla.dueAt),
    warnAt: { 75: warnAt(75), 90: warnAt(90) },
    remainingMs: Math.max(0, Math.round(sla.targetMs - elapsed)),
  };
}

/** The one clock a ticket card shows: an open response clock first, then resolution. */
export function primaryClock(instances: SlaInstance[]): SlaInstance | null {
  const open = instances.filter((s) => s.state === 'running' || s.state === 'paused');
  const byMetric = (list: SlaInstance[]) => list.find((s) => s.metric === 'response') ?? list[0] ?? null;
  return byMetric(open) ?? instances.find((s) => s.metric === 'resolution') ?? instances[0] ?? null;
}

// -------------------------------------------------------------- service ----

interface SlaRow {
  id: string;
  tenant_id: string;
  ticket_id: string;
  metric: SlaMetric;
  calendar_id: string;
  state: SlaState;
  target_ms: string;
  elapsed_ms: string;
  segment_started_at: Date | null;
  due_at: Date | null;
  paused_at: Date | null;
  breached: boolean;
  warned_thresholds: number[];
  generation: number;
  warn_thresholds: number[];
}

const SELECT_SLA = `
  SELECT s.*, p.warn_thresholds
    FROM sla_instance s
    JOIN sla_policy p ON p.tenant_id = s.tenant_id AND p.id = s.policy_id`;

function fromRow(r: SlaRow): SlaInstance {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    ticketId: r.ticket_id,
    metric: r.metric,
    calendarId: r.calendar_id,
    state: r.state,
    targetMs: Number(r.target_ms),
    elapsedMs: Number(r.elapsed_ms),
    segmentStartedAt: r.segment_started_at?.getTime() ?? null,
    dueAt: r.due_at?.getTime() ?? null,
    pausedAt: r.paused_at?.getTime() ?? null,
    breached: r.breached,
    warnedThresholds: r.warned_thresholds,
    generation: r.generation,
  };
}

const toDate = (ms: number | null) => (ms === null ? null : new Date(ms));

export class SlaService {
  constructor(
    private readonly db: Db,
    private readonly queue: TimerQueue,
    private readonly calendars: CalendarRepo,
    private readonly now: Clock = Date.now,
  ) {}

  /** Active policies of the tenant (from the transaction's context) that apply to this ticket. */
  async policiesFor(tx: Tx, target: PolicyTarget): Promise<SlaPolicy[]> {
    const rows = await tx.query<SlaPolicyCandidate>(
      `SELECT id, calendar_id AS "calendarId", metric, target_minutes AS "targetMinutes",
              warn_thresholds AS "warnThresholds", match, sort_order AS "sortOrder"
         FROM sla_policy
        WHERE tenant_id = current_setting('app.tenant_id')::uuid AND active AND ticket_type::text = $1`,
      [target.type],
    );
    return selectPolicies(rows, target);
  }

  /** Called in the transaction that creates the ticket. */
  async startForTicket(tx: Tx, tenantId: string, ticketId: string, policies: SlaPolicy[]): Promise<void> {
    const now = this.now();
    for (const policy of policies) {
      const cal = await this.calendars.get(tx, policy.calendarId);
      const [{ id }] = await tx.query<{ id: string }>('SELECT gen_random_uuid() AS id');
      const sla = startClock(
        { id, tenantId, ticketId, metric: policy.metric, calendarId: policy.calendarId },
        policy.targetMinutes * 60_000,
        cal,
        now,
      );
      await tx.query(
        `INSERT INTO sla_instance
           (id, tenant_id, ticket_id, policy_id, calendar_id, metric, state, target_ms, elapsed_ms,
            segment_started_at, due_at, generation)
         VALUES ($1,$2,$3,$4,$5,$6,'running',$7,0,$8,$9,1)`,
        [id, tenantId, ticketId, policy.id, policy.calendarId, policy.metric, sla.targetMs, toDate(now), toDate(sla.dueAt)],
      );
      await this.emit(tx, sla, 'sla.started', {});
      await this.schedule(sla, cal, policy.warnThresholds);
    }
  }

  /**
   * Called by the ticket state machine, inside its transaction, after every
   * status change. Pauses on Pending Customer/Vendor, resumes on leaving it,
   * completes the response clock on first agent reply and the resolution
   * clock on Resolved, and restarts resolution when a ticket is reopened.
   */
  async onTicketStatusChanged(tx: Tx, tenantId: string, ticketId: string, from: string, to: string): Promise<void> {
    const now = this.now();
    const rows = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.ticket_id = $1 FOR UPDATE OF s`, [ticketId]);
    for (const row of rows) {
      const before = fromRow(row);
      const cal = await this.calendars.get(tx, before.calendarId);
      let after = before;

      if (PAUSING_STATUSES.has(to)) after = pauseClock(before, cal, now);
      else if (PAUSING_STATUSES.has(from)) after = resumeClock(before, cal, now);

      // Resolving stops the resolution clock; a ticket that is cancelled or closed
      // stops every clock, including a response clock nobody answered.
      if (
        (before.metric === 'resolution' && to === 'resolved') ||
        to === 'cancelled' ||
        to === 'closed'
      ) {
        after = completeClock(after, cal, now);
      }
      if (before.metric === 'resolution' && from === 'resolved' && to === 'in_progress') {
        after = this.reopen(before, cal, now);
      }
      if (after === before) continue;

      await this.save(tx, after);
      await this.emit(tx, after, `sla.${after.state === 'running' ? 'resumed' : after.state}`, { from: before.state });
      await this.schedule(after, cal, row.warn_thresholds);
    }
  }

  /** First public agent reply stops the response clock. */
  async onFirstResponse(tx: Tx, ticketId: string): Promise<void> {
    await this.mutate(tx, ticketId, 'response', (sla, cal, now) => completeClock(sla, cal, now));
  }

  /** Priority change: same elapsed time, new target. */
  async onTargetChanged(tx: Tx, ticketId: string, metric: SlaMetric, targetMinutes: number): Promise<void> {
    await this.mutate(tx, ticketId, metric, (sla, cal, now) => retargetClock(sla, cal, targetMinutes * 60_000, now));
  }

  /** BullMQ processor for the `sla-timers` queue. Safe to run more than once. */
  async handleTimer(job: TimerJob): Promise<'applied' | 'stale' | 'early'> {
    return this.db.withTenant(job.tenantId, async (tx) => {
      const [row] = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.id = $1 FOR UPDATE OF s`, [job.slaId]);
      if (!row) return 'stale';
      const sla = fromRow(row);
      if (sla.generation !== job.generation || sla.state !== 'running') return 'stale';

      const cal = await this.calendars.get(tx, sla.calendarId);
      const now = this.now();
      const elapsed = elapsedAt(sla, cal, now);

      if (job.kind === 'warn') {
        if (sla.warnedThresholds.includes(job.threshold)) return 'stale';
        if (elapsed < (sla.targetMs * job.threshold) / 100) return 'early';
        const after = { ...sla, warnedThresholds: [...sla.warnedThresholds, job.threshold] };
        await this.save(tx, after);
        await this.emit(tx, after, 'sla.warning', { threshold: job.threshold, dueAt: sla.dueAt });
        return 'applied';
      }

      if (sla.breached) return 'stale';
      if (elapsed < sla.targetMs) return 'early';
      // The clock keeps running after a breach so reports show total overrun.
      const after = { ...sla, breached: true };
      await this.save(tx, after);
      await this.emit(tx, after, 'sla.breached', { dueAt: sla.dueAt });
      return 'applied';
    });
  }

  /**
   * Safety net, run every minute. Re-enqueues timers for clocks whose warning
   * or breach is overdue but unrecorded: a lost Redis job, a worker outage, or
   * a restore from backup.
   */
  async sweep(limit = 500): Promise<number> {
    const overdue = await this.db.asSystem((tx) =>
      tx.query<SlaRow>(
        `${SELECT_SLA}
          WHERE s.state = 'running' AND NOT s.breached AND s.due_at <= now()
          ORDER BY s.due_at
          LIMIT $1`,
        [limit],
      ),
    );
    // A new job id every minute. BullMQ ignores an id it still remembers, and failed jobs are
    // kept for 7 days: with a fixed id, one failed sweep would block every later one.
    // Repeats are harmless, handleTimer records a breach once.
    const minute = Math.floor(this.now() / 60_000);
    for (const row of overdue) {
      const sla = fromRow(row);
      await this.queue.schedule(
        `sweep.${sla.id}.${sla.generation}.${minute}`,
        { tenantId: sla.tenantId, slaId: sla.id, generation: sla.generation, kind: 'breach', threshold: 100 },
        this.now(),
      );
    }
    return overdue.length;
  }

  // ---------------------------------------------------------- internals --

  private reopen(sla: SlaInstance, cal: BusinessCalendar, now: number): SlaInstance {
    const remaining = Math.max(0, sla.targetMs - sla.elapsedMs);
    return {
      ...sla,
      state: 'running',
      segmentStartedAt: now,
      dueAt: addBusinessMs(cal, now, remaining),
      pausedAt: null,
      generation: sla.generation + 1,
    };
  }

  private async mutate(
    tx: Tx,
    ticketId: string,
    metric: SlaMetric,
    change: (sla: SlaInstance, cal: BusinessCalendar, now: number) => SlaInstance,
  ): Promise<void> {
    const [row] = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.ticket_id = $1 AND s.metric = $2 FOR UPDATE OF s`, [ticketId, metric]);
    if (!row) return;
    const before = fromRow(row);
    const cal = await this.calendars.get(tx, before.calendarId);
    const after = change(before, cal, this.now());
    if (after === before) return;
    await this.save(tx, after);
    await this.emit(tx, after, `sla.${after.state === 'running' ? 'retargeted' : after.state}`, { from: before.state });
    await this.schedule(after, cal, row.warn_thresholds);
  }

  private async save(tx: Tx, sla: SlaInstance): Promise<void> {
    await tx.query(
      `UPDATE sla_instance
          SET state = $2, target_ms = $3, elapsed_ms = $4, segment_started_at = $5, due_at = $6,
              paused_at = $7, breached = $8, warned_thresholds = $9, generation = $10, updated_at = now()
        WHERE id = $1`,
      [
        sla.id,
        sla.state,
        sla.targetMs,
        Math.round(sla.elapsedMs),
        toDate(sla.segmentStartedAt),
        toDate(sla.dueAt),
        toDate(sla.pausedAt),
        sla.breached,
        sla.warnedThresholds,
        sla.generation,
      ],
    );
  }

  /** Outbox row: committed with the state change, relayed to the rule engine and notifiers. */
  private async emit(tx: Tx, sla: SlaInstance, type: string, data: Record<string, unknown>): Promise<void> {
    await tx.query(
      `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
       VALUES ($1, $2, 'ticket', $3, $4)`,
      [sla.tenantId, type, sla.ticketId, JSON.stringify({ slaId: sla.id, metric: sla.metric, state: sla.state, ...data })],
    );
  }

  /**
   * Timers are enqueued before the transaction commits. That is safe: a job
   * that fires for a rolled-back change finds no matching generation and
   * exits as stale.
   */
  private async schedule(sla: SlaInstance, cal: BusinessCalendar, warnThresholds: number[]): Promise<void> {
    for (const { job, runAt } of timersFor(sla, cal, warnThresholds)) {
      await this.queue.schedule(`${job.slaId}.${job.generation}.${job.kind}.${job.threshold}`, job, runAt);
    }
  }

  /** SLA badge data for a set of tickets, read inside the caller's transaction. */
  async viewsForTickets(tx: Tx, ticketIds: string[]): Promise<Map<string, SlaView>> {
    const views = new Map<string, SlaView>();
    if (ticketIds.length === 0) return views;
    const rows = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.ticket_id = ANY($1::uuid[]) AND s.tenant_id = current_setting('app.tenant_id')::uuid`, [ticketIds]);
    const byTicket = new Map<string, SlaInstance[]>();
    for (const row of rows) {
      const sla = fromRow(row);
      byTicket.set(sla.ticketId, [...(byTicket.get(sla.ticketId) ?? []), sla]);
    }
    const calendars = new Map<string, BusinessCalendar>();
    const now = this.now();
    for (const [ticketId, instances] of byTicket) {
      const sla = primaryClock(instances);
      if (!sla) continue;
      let cal = calendars.get(sla.calendarId);
      if (!cal) {
        cal = await this.calendars.get(tx, sla.calendarId);
        calendars.set(sla.calendarId, cal);
      }
      views.set(ticketId, toView(sla, cal, now));
    }
    return views;
  }

  /** Get all SLA instances for a ticket. */
  async getInstances(tenantId: string, ticketId: string): Promise<SlaInstance[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.ticket_id = $1 AND s.tenant_id = current_setting('app.tenant_id')::uuid ORDER BY s.metric`, [ticketId]);
      return rows.map(fromRow);
    });
  }

  /** Pause a specific SLA instance (used by controller). */
  async pauseClock(tenantId: string, instanceId: string, reason: 'pending_customer' | 'pending_vendor'): Promise<void> {
    await this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.id = $1 AND s.tenant_id = current_setting('app.tenant_id')::uuid FOR UPDATE OF s`, [instanceId]);
      if (!row) return;
      const sla = fromRow(row);
      const cal = await this.calendars.get(tx, sla.calendarId);
      const after = pauseClock(sla, cal, this.now());
      if (after === sla) return;
      await this.save(tx, after);
      await this.emit(tx, after, 'sla.paused', { reason, from: sla.state });
      await this.schedule(after, cal, row.warn_thresholds);
    });
  }

  /** Resume a specific SLA instance (used by controller). */
  async resumeClock(tenantId: string, instanceId: string): Promise<void> {
    await this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.query<SlaRow>(`${SELECT_SLA} WHERE s.id = $1 AND s.tenant_id = current_setting('app.tenant_id')::uuid FOR UPDATE OF s`, [instanceId]);
      if (!row) return;
      const sla = fromRow(row);
      const cal = await this.calendars.get(tx, sla.calendarId);
      const after = resumeClock(sla, cal, this.now());
      if (after === sla) return;
      await this.save(tx, after);
      await this.emit(tx, after, 'sla.resumed', { from: sla.state });
      await this.schedule(after, cal, row.warn_thresholds);
    });
  }

  /** List all SLA policies for a tenant. */
  async listPolicies(tenantId: string): Promise<SlaPolicy[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query<SlaPolicy>(
        `SELECT id, calendar_id AS "calendarId", metric, target_minutes AS "targetMinutes", warn_thresholds AS "warnThresholds" FROM sla_policy WHERE tenant_id = current_setting('app.tenant_id')::uuid AND active ORDER BY ticket_type, metric, sort_order`,
      );
      return rows;
    });
  }
}
