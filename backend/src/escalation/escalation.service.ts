/**
 * Escalation engine.
 *
 * Steps are started by SLA milestones (events from the outbox) or by time
 * passing without an acknowledgement (the timer). Both take the ticket row lock
 * first, so replicas and retries cannot run two steps of one ticket at once,
 * and escalation_event's unique step_key means a step never fires twice.
 *
 * Firing a step writes its history and a 'ticket.escalated' event in the same
 * transaction; the outbox then delivers it by the usual channels.
 */
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { LoggerService } from '../common/logging/logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import type { EventConsumer, OutboxEvent } from '../events/types';
import { addBusinessMs } from '../sla/business-calendar';
import { PgCalendarRepo } from '../sla/sla.module';
import { Database } from '../tickets/database.module';
import type { Actor } from '../tickets/tickets.service';
import { Policy, Target, isSla, selectPolicy, slaStep, waitingStep } from './policy';

const POLL_MS = 5_000;
const FINISHED = ['resolved', 'closed', 'cancelled'];
const PENDING = ['pending_customer', 'pending_vendor'];
/** next_step value of the reminder that follows a manual escalation nobody acknowledged. */
const REMINDER = -1;
const REMINDER_MINUTES = 30;

/** Used when a ticket matches no policy but someone escalates it by hand. */
const MANUAL_POLICY: Policy = {
  name: 'Manual escalation', match: {}, businessHours: false, requireNote: false, steps: [],
  fallback: ['role:change_manager', 'role:tenant_admin'],
};

interface TicketRow {
  id: string; number: string; type: string; status: string; priority: number; impact: number; urgency: number;
  category: string | null; channel: string; assignee_id: string | null; assignment_group_id: string | null; next_group_id: string | null;
  next_group_name: string | null; restricted: boolean;
}

interface Run {
  id: string; policy: Policy; status: 'active' | 'acknowledged' | 'finished'; level: number; metric: string | null;
  next_step: number | null; next_step_at: Date | null; last_fired_at: Date | null;
}

export interface ManualEscalation { path: 'expert' | 'management'; reason: string; transfer?: boolean }

@Injectable()
export class EscalationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new LoggerService(EscalationService.name);
  private readonly calendars = new PgCalendarRepo();
  private timer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;

  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Inject('DATABASE') private readonly db: Database,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.ESCALATION_ENABLED === 'false') return;
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = this.poll()
        .catch((e) => this.logger.warn('Escalation timer failed; will retry', { error: (e as Error).message }))
        .finally(() => (this.polling = null));
    }, POLL_MS);
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.polling;
  }

  // ---------------------------------------------------------- automatic --

  /** 'sla.warning' (75%, 90% ...) and 'sla.breached' (100%). */
  async onSlaMilestone(event: OutboxEvent): Promise<void> {
    const percent = event.type === 'sla.breached' ? 100 : Number(event.payload.threshold);
    const metric = String(event.payload.metric ?? '');
    await this.db.withTenant(event.tenantId, async (tx) => {
      const ticket = await this.lockTicket(tx, event.entityId);
      if (!ticket || FINISHED.includes(ticket.status)) return;
      const run = await this.openRun(tx, ticket);
      const policy = run?.policy ?? (await this.policyFor(tx, ticket));
      const index = policy ? slaStep(policy.steps, percent) : -1;
      if (!policy || index < 0) return;
      const what = metric === 'response' ? 'first response' : 'resolution';
      const reason = percent === 100 ? `The ${what} deadline was missed` : `${percent}% of the ${what} time is used`;
      // The normal SLA alert already reached these people; do not alert them twice.
      const told = await this.resolve(tx, ticket, percent === 100 ? ['assignee', 'group'] : [ticket.assignee_id ? 'assignee' : 'group'], false);
      await this.fire(tx, ticket, run ?? (await this.startRun(tx, ticket, policy)), { index, metric, reason, told: ticket.assignment_group_id || ticket.assignee_id ? told : [] });
    });
  }

  /** Work finished: stop. Someone started work after the last alert: that counts as acknowledging it. */
  async onStatusChanged(event: OutboxEvent): Promise<void> {
    await this.db.withTenant(event.tenantId, async (tx) => {
      const ticket = await this.lockTicket(tx, event.entityId);
      const run = ticket && (await this.openRun(tx, ticket));
      if (!ticket || !run) return;
      if (FINISHED.includes(ticket.status)) {
        await tx.query(`UPDATE escalation_run SET status = 'finished', finished_at = now(), next_step = NULL, next_step_at = NULL WHERE id = $1`, [run.id]);
        await this.record(tx, run, ticket, 'finished', 'finished', `Escalation ended: ticket ${ticket.status}`);
      } else if (event.payload.to === 'in_progress' && run.status === 'active' && run.last_fired_at && event.createdAt > run.last_fired_at) {
        await this.markAcknowledged(tx, run, ticket, event.payload.actorId ?? null, 'Started work on the ticket');
      }
    });
  }

  /** Runs every step whose waiting time is over. Public for tests. */
  async poll(): Promise<void> {
    const due = await this.dueRuns();
    for (const { id, tenant_id, ticket_id } of due) {
      try {
        await this.db.withTenant(tenant_id, (tx) => this.fireDue(tx, ticket_id));
      } catch (e) {
        this.logger.error('Escalation step failed; retrying in a minute', e, { runId: id });
        await this.db.withTenant(tenant_id, (tx) => tx.query(`UPDATE escalation_run SET next_step_at = now() + interval '1 minute' WHERE id = $1`, [id]));
      }
    }
  }

  private async fireDue(tx: PoolClient, ticketId: string) {
    const ticket = await this.lockTicket(tx, ticketId);
    const run = ticket && (await this.openRun(tx, ticket));
    // Checked again under the lock: it may have been acknowledged or fired meanwhile.
    if (!ticket || !run || run.status !== 'active' || run.next_step === null || !run.next_step_at || run.next_step_at.getTime() > Date.now()) return;
    if (FINISHED.includes(ticket.status)) return void (await this.schedule(tx, run, null, null));
    if (PENDING.includes(ticket.status)) {
      // Waiting for the customer or a supplier: nobody here can act, so look again later.
      return void (await tx.query(`UPDATE escalation_run SET next_step_at = now() + interval '5 minutes' WHERE id = $1`, [run.id]));
    }
    if (run.next_step === REMINDER) {
      await this.fire(tx, ticket, run, { index: REMINDER, metric: '', reason: `Nobody acknowledged the escalation within ${REMINDER_MINUTES} minutes`, told: [] });
      return;
    }
    const step = run.policy.steps[run.next_step];
    const minutes = step && !isSla(step.when) ? step.when.unacknowledged : 0;
    await this.fire(tx, ticket, run, { index: run.next_step, metric: run.metric ?? '', reason: `Nobody acknowledged the previous alert within ${minutes} minutes`, told: [] });
  }

  // ------------------------------------------------------------- people --

  async escalate(actor: Actor, ticketId: string, input: ManualEscalation) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const ticket = await this.lockTicket(tx, ticketId);
      if (!ticket) throw new NotFoundException('Ticket not found');
      if (FINISHED.includes(ticket.status)) throw new BadRequestException(`A ${ticket.status} ticket cannot be escalated`);
      if (input.transfer && !ticket.next_group_id) throw new BadRequestException('This ticket\'s group has no next group to move to');
      if (input.transfer && ticket.restricted && !actor.roles.includes('tenant_admin')) {
        throw new BadRequestException('Only an administrator can move a restricted ticket to another group');
      }

      const targets: Target[] = input.path === 'expert' ? ['next_group'] : ['assignee_manager', 'role:change_manager'];
      const run = (await this.openRun(tx, ticket)) ?? (await this.startRun(tx, ticket, (await this.policyFor(tx, ticket)) ?? MANUAL_POLICY));
      const recipients = (await this.recipients(tx, ticket, targets, run.policy.fallback)).filter((id) => id !== actor.id);
      if (recipients.length === 0) throw new ConflictException('There is nobody to escalate to. Ask an administrator to complete the escalation settings.');

      const moved = input.transfer ? await this.transfer(tx, ticket) : '';
      const summary = `Escalated ${input.path === 'expert' ? 'for expert help' : 'to management'}${moved}`;
      await this.record(tx, run, ticket, 'manual', `manual:${randomUUID()}`, summary, { note: input.reason, actorId: actor.id, recipients });
      await this.announce(tx, ticket, run.level + 1, recipients, summary, input.reason, actor.id);
      // Keep a step that is already counting down; otherwise remind the fallback if nobody reacts.
      const waiting = run.status === 'active' && run.next_step_at !== null;
      await tx.query(
        `UPDATE escalation_run SET status = 'active', level = level + 1, last_fired_at = clock_timestamp(), acknowledged_by = NULL, acknowledged_at = NULL,
                next_step = CASE WHEN $2 THEN next_step ELSE $3::int END,
                next_step_at = CASE WHEN $2 THEN next_step_at ELSE $4::timestamptz END
          WHERE id = $1`,
        [run.id, waiting, REMINDER, new Date(Date.now() + REMINDER_MINUTES * 60_000)],
      );
      this.metrics.escalations.inc({ kind: 'manual' });
      return this.view(tx, ticketId);
    }, { actorId: actor.id, roles: actor.roles });
  }

  async acknowledge(actor: Actor, ticketId: string, note?: string) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const ticket = await this.lockTicket(tx, ticketId);
      if (!ticket) throw new NotFoundException('Ticket not found');
      const run = await this.openRun(tx, ticket);
      if (!run) throw new BadRequestException('This ticket is not escalated');
      if (run.policy.requireNote && !note?.trim()) throw new BadRequestException('A note is required to acknowledge this escalation');
      if (run.status === 'active') await this.markAcknowledged(tx, run, ticket, actor.id, note?.trim() || null);
      return this.view(tx, ticketId);
    }, { actorId: actor.id, roles: actor.roles });
  }

  async get(actor: Actor, ticketId: string) {
    return this.db.withTenant(actor.tenantId, async (tx) => {
      const seen = await tx.query(`SELECT 1 FROM ticket WHERE id = $1 AND tenant_id = current_setting('app.tenant_id')::uuid`, [ticketId]);
      if (seen.rowCount === 0) throw new NotFoundException('Ticket not found');
      return this.view(tx, ticketId);
    }, { actorId: actor.id, roles: actor.roles });
  }

  // ---------------------------------------------------------- internals --

  private async fire(tx: PoolClient, ticket: TicketRow, run: Run, f: { index: number; metric: string; reason: string; told: string[] }) {
    const step = f.index === REMINDER ? { notify: run.policy.fallback, transfer: false } : run.policy.steps[f.index];
    const next = f.index === REMINDER ? null : waitingStep(run.policy.steps, f.index);
    const nextAt = next ? await this.after(tx, ticket, run.policy, next.minutes) : null;
    // The other SLA clock may have a countdown running (say, response breached while resolution
    // reaches 75%). Keep it unless this step leads further, or is the one being waited for.
    const pending = run.status === 'active' && run.next_step_at !== null && run.next_step !== null && run.next_step !== f.index;
    const keep = pending && (!next || (run.next_step as number) >= next.index);
    const key = f.index === REMINDER ? `reminder:${run.level}` : `step:${f.index}:${f.metric}`;

    const recipients = await this.recipients(tx, ticket, step.notify, run.policy.fallback);
    // Moving a restricted ticket would open it to another group, so only a person may decide that.
    const moved = step.transfer && ticket.next_group_id && !ticket.restricted ? await this.transfer(tx, ticket) : '';
    const fired = await this.record(tx, run, ticket, f.index === REMINDER ? 'reminder' : 'step', key, `${f.reason}${moved}`, { recipients });
    if (!fired) {
      // Already fired (a repeated event, or a step reached again after acknowledging): only move on.
      if (run.next_step === f.index) await this.schedule(tx, run, next?.index ?? null, nextAt);
      return;
    }
    await tx.query(
      `UPDATE escalation_run SET status = 'active', level = level + 1, metric = $2, last_fired_at = clock_timestamp(),
              acknowledged_by = NULL, acknowledged_at = NULL, next_step = $3, next_step_at = $4
        WHERE id = $1`,
      keep ? [run.id, run.metric, run.next_step, run.next_step_at] : [run.id, f.metric || run.metric, next?.index ?? null, nextAt],
    );
    const fresh = recipients.filter((id) => !f.told.includes(id));
    await this.announce(tx, ticket, run.level + 1, fresh, `${f.reason}${moved}`, null, null);
    this.metrics.escalations.inc({ kind: f.index === REMINDER ? 'reminder' : 'step' });
  }

  private announce(tx: PoolClient, ticket: TicketRow, level: number, recipients: string[], reason: string, note: string | null, actorId: string | null) {
    return tx.query(
      `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
       VALUES (current_setting('app.tenant_id')::uuid, 'ticket.escalated', 'ticket', $1, $2)`,
      [ticket.id, JSON.stringify({ level, recipients, reason, note, actorId })],
    );
  }

  /** Returns false when this step was already recorded. */
  private async record(tx: PoolClient, run: Run, ticket: TicketRow, kind: string, key: string, summary: string, x: { note?: string | null; actorId?: string | null; recipients?: string[] } = {}) {
    const { rowCount } = await tx.query(
      `INSERT INTO escalation_event (tenant_id, run_id, ticket_id, kind, step_key, summary, note, actor_id, recipients)
       VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8::uuid[])
       ON CONFLICT (tenant_id, run_id, step_key) DO NOTHING`,
      [run.id, ticket.id, kind, key, summary, x.note ?? null, x.actorId ?? null, x.recipients ?? []],
    );
    return rowCount === 1;
  }

  private async markAcknowledged(tx: PoolClient, run: Run, ticket: TicketRow, actorId: string | null, note: string | null) {
    await tx.query(
      `UPDATE escalation_run SET status = 'acknowledged', acknowledged_by = $2, acknowledged_at = now(), next_step = NULL, next_step_at = NULL WHERE id = $1`,
      [run.id, actorId],
    );
    await this.record(tx, run, ticket, 'acknowledged', `ack:${randomUUID()}`, 'Escalation acknowledged', { note, actorId });
    if (run.last_fired_at) this.metrics.escalationAck.observe((Date.now() - run.last_fired_at.getTime()) / 1000);
  }

  /** Moves the ticket to the next group. The new group picks who works on it. */
  private async transfer(tx: PoolClient, ticket: TicketRow): Promise<string> {
    await tx.query(
      `UPDATE ticket SET assignment_group_id = $2, assignee_id = NULL,
              status = CASE WHEN status IN ('new', 'in_progress') THEN 'assigned' ELSE status END
        WHERE id = $1`,
      [ticket.id, ticket.next_group_id],
    );
    return `. Moved to ${ticket.next_group_name}`;
  }

  private async recipients(tx: PoolClient, ticket: TicketRow, targets: Target[], fallback: Target[]): Promise<string[]> {
    const found = await this.resolve(tx, ticket, targets, true);
    if (found.length) return found;
    for (const f of fallback) {
      const ids = await this.resolve(tx, ticket, [f], true);
      if (ids.length) return ids;
    }
    this.logger.error('Escalation reached nobody, and its fallback is empty', undefined, { ticketId: ticket.id });
    return [];
  }

  /** Turns relationships into the active people they mean right now. */
  private async resolve(tx: PoolClient, ticket: TicketRow, targets: Target[], firstLine: boolean): Promise<string[]> {
    const roles = targets.filter((t) => t.startsWith('role:')).map((t) => t.slice(5));
    const { rows } = await tx.query(
      `WITH first_line AS (
         SELECT id FROM assignment_group g WHERE g.tenant_id = current_setting('app.tenant_id')::uuid
            AND EXISTS (SELECT 1 FROM group_member m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id)
          ORDER BY tier, name LIMIT 1),
       groups AS (
         SELECT $2::uuid AS id WHERE 'group' = ANY($1) AND $2::uuid IS NOT NULL
         UNION SELECT id FROM first_line WHERE 'group' = ANY($1) AND $2::uuid IS NULL AND $6
         UNION SELECT $3::uuid WHERE 'next_group' = ANY($1) AND $3::uuid IS NOT NULL)
       SELECT u.id FROM app_user u
        WHERE u.tenant_id = current_setting('app.tenant_id')::uuid AND u.active
          AND (   (u.id = $4::uuid AND 'assignee' = ANY($1))
               OR u.roles::text[] && $5::text[]
               OR u.id IN (SELECT m.user_id FROM group_member m JOIN groups ON groups.id = m.group_id WHERE m.tenant_id = u.tenant_id)
               OR ('assignee_manager' = ANY($1) AND u.id = (SELECT a.manager_id FROM app_user a WHERE a.tenant_id = u.tenant_id AND a.id = $4::uuid)))
        ORDER BY u.id`,
      [targets, ticket.assignment_group_id, ticket.next_group_id, ticket.assignee_id, roles, firstLine],
    );
    return rows.map((r) => r.id);
  }

  private async lockTicket(tx: PoolClient, id: string): Promise<TicketRow | null> {
    const { rows } = await tx.query(
      `SELECT t.id, t.number, t.type::text AS type, t.status, t.priority, t.impact, t.urgency, t.category, t.channel, t.assignee_id, t.assignment_group_id,
              t.sensitivity = 'restricted' AS restricted, n.id AS next_group_id, n.name AS next_group_name
         FROM ticket t
         LEFT JOIN assignment_group g ON g.tenant_id = t.tenant_id AND g.id = t.assignment_group_id
         LEFT JOIN assignment_group n ON n.tenant_id = g.tenant_id AND n.id = g.escalation_group_id
        WHERE t.id = $1 AND t.tenant_id = current_setting('app.tenant_id')::uuid
          FOR UPDATE OF t`,
      [id],
    );
    return rows[0] ?? null;
  }

  private async openRun(tx: PoolClient, ticket: TicketRow): Promise<Run | null> {
    const { rows } = await tx.query(`SELECT * FROM escalation_run WHERE ticket_id = $1 AND status <> 'finished'`, [ticket.id]);
    return rows[0] ?? null;
  }

  private async startRun(tx: PoolClient, ticket: TicketRow, policy: Policy): Promise<Run> {
    const { rows } = await tx.query(
      `INSERT INTO escalation_run (tenant_id, ticket_id, policy) VALUES (current_setting('app.tenant_id')::uuid, $1, $2) RETURNING *`,
      [ticket.id, JSON.stringify(policy)],
    );
    return rows[0];
  }

  private async policyFor(tx: PoolClient, ticket: TicketRow): Promise<Policy | null> {
    const { rows } = await tx.query(
      `SELECT name, match, business_hours AS "businessHours", require_note AS "requireNote", steps, fallback, sort_order AS "sortOrder"
         FROM escalation_policy WHERE tenant_id = current_setting('app.tenant_id')::uuid AND active`,
    );
    return selectPolicy(rows, ticket);
  }

  private schedule(tx: PoolClient, run: Run, step: number | null, at: Date | null) {
    return tx.query(`UPDATE escalation_run SET next_step = $2, next_step_at = $3 WHERE id = $1`, [run.id, step, at]);
  }

  /** When a wait of `minutes` ends: plain time, or working time of the ticket's SLA calendar. */
  private async after(tx: PoolClient, ticket: TicketRow, policy: Policy, minutes: number): Promise<Date> {
    if (policy.businessHours) {
      const { rows } = await tx.query(`SELECT calendar_id FROM sla_instance WHERE ticket_id = $1 ORDER BY metric DESC LIMIT 1`, [ticket.id]);
      if (rows[0]) {
        const calendar = await this.calendars.get({ query: async (sql, params) => (await tx.query(sql, params as unknown[])).rows }, rows[0].calendar_id);
        return new Date(addBusinessMs(calendar, Date.now(), minutes * 60_000));
      }
    }
    return new Date(Date.now() + minutes * 60_000);
  }

  private async view(tx: PoolClient, ticketId: string) {
    const run = await tx.query(
      `SELECT r.status, r.level, r.next_step_at AS "nextStepAt", r.acknowledged_at AS "acknowledgedAt", u.display_name AS "acknowledgedBy",
              r.policy ->> 'name' AS "policyName", COALESCE((r.policy ->> 'requireNote')::boolean, false) AS "requireNote"
         FROM escalation_run r LEFT JOIN app_user u ON u.tenant_id = r.tenant_id AND u.id = r.acknowledged_by
        WHERE r.ticket_id = $1 AND r.tenant_id = current_setting('app.tenant_id')::uuid AND r.status <> 'finished'`,
      [ticketId],
    );
    const history = await tx.query(
      `SELECT e.id, e.kind, e.summary, e.note, e.created_at AS at, a.display_name AS actor,
              ARRAY(SELECT u.display_name FROM app_user u WHERE u.tenant_id = e.tenant_id AND u.id = ANY(e.recipients) ORDER BY 1) AS recipients
         FROM escalation_event e LEFT JOIN app_user a ON a.tenant_id = e.tenant_id AND a.id = e.actor_id
        WHERE e.ticket_id = $1 AND e.tenant_id = current_setting('app.tenant_id')::uuid ORDER BY e.created_at DESC LIMIT 100`,
      [ticketId],
    );
    const next = await tx.query(
      `SELECT n.name FROM ticket t JOIN assignment_group g ON g.tenant_id = t.tenant_id AND g.id = t.assignment_group_id
         JOIN assignment_group n ON n.tenant_id = g.tenant_id AND n.id = g.escalation_group_id WHERE t.id = $1`,
      [ticketId],
    );
    return { current: run.rows[0] ?? null, history: history.rows, nextGroup: next.rows[0]?.name ?? null };
  }

  private async dueRuns(): Promise<Array<{ id: string; tenant_id: string; ticket_id: string }>> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE itsm_worker');
      const { rows } = await client.query(
        `SELECT id, tenant_id, ticket_id FROM escalation_run WHERE status = 'active' AND next_step_at <= now() ORDER BY next_step_at LIMIT 100`,
      );
      await client.query('COMMIT');
      return rows;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}

/** Feeds SLA and status events from the outbox to the engine. */
@Injectable()
export class EscalationConsumer implements EventConsumer {
  readonly name = 'escalation';
  constructor(private readonly escalation: EscalationService) {}

  handles(type: string) {
    return process.env.ESCALATION_ENABLED !== 'false' && ['sla.warning', 'sla.breached', 'ticket.status_changed'].includes(type);
  }

  handle(event: OutboxEvent) {
    return event.type === 'ticket.status_changed' ? this.escalation.onStatusChanged(event) : this.escalation.onSlaMilestone(event);
  }
}
