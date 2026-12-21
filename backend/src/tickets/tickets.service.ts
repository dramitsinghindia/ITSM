import { Injectable, Inject, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Database } from './database.module';
import { SlaService, SlaView, Tx } from '../sla/sla.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { LoggerService } from '../common/logging/logger.service';

export type TicketStatus =
  | 'new'
  | 'assigned'
  | 'in_progress'
  | 'pending_customer'
  | 'pending_vendor'
  | 'resolved'
  | 'closed'
  | 'cancelled';

export const OPEN_STATUSES: TicketStatus[] = ['new', 'assigned', 'in_progress', 'pending_customer', 'pending_vendor'];

/** Server-side state machine. The frontend mirrors it only for instant feedback. */
export const VALID_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  new: ['assigned', 'cancelled'],
  assigned: ['in_progress', 'cancelled'],
  in_progress: ['assigned', 'pending_customer', 'pending_vendor', 'resolved', 'cancelled'],
  pending_customer: ['in_progress', 'resolved', 'cancelled'],
  pending_vendor: ['in_progress', 'cancelled'],
  resolved: ['in_progress', 'closed'],
  closed: [],
  cancelled: [],
};

export interface NewTicket {
  type: 'incident' | 'request' | 'problem' | 'change';
  title: string;
  description?: string;
  impact?: 1 | 2 | 3;
  urgency?: 1 | 2 | 3;
  category?: string;
  categoryId?: string;
  requesterId?: string;
  assignmentGroupId?: string;
  assigneeId?: string;
  channel?: 'portal' | 'email' | 'slack' | 'teams' | 'api' | 'monitoring' | 'phone';
}

/** Who is acting. Always taken from the verified access token. */
export interface Actor {
  id: string;
  tenantId: string;
  roles: string[];
}

export interface TriageSuggestionView {
  source: 'knn' | 'llm' | 'none';
  category: { value: string; confidence: number } | null;
  assignmentGroup: { id: string; name: string; confidence: number } | null;
  confidence: number;
  evidence: string[];
  applied: boolean;
}

export interface TicketWithDetails {
  id: string;
  tenant_id: string;
  number: string;
  type: 'incident' | 'request' | 'problem' | 'change';
  title: string;
  description: string;
  status: TicketStatus;
  priority: 1 | 2 | 3 | 4 | 5;
  category: string | null;
  category_id: string | null;
  category_name: string | null;
  is_major: boolean;
  child_count: number;
  requester_id: string;
  requester_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  assignment_group_id: string | null;
  assignment_group_name: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  sla: SlaView | null;
  ai_triage: TriageSuggestionView | null;
}

export interface Activity {
  id: string;
  kind: 'comment' | 'work_note' | 'status' | 'sla' | 'system';
  author: string;
  body: string;
  at: string;
}

const STAFF_ROLES = ['tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin', 'agent', 'group_manager'];
const isStaff = (actor: Actor) => actor.roles.some((r) => STAFF_ROLES.includes(r));

const TICKET_SELECT = `
  SELECT
    t.id, t.tenant_id, t.number, t.type, t.title, t.description, t.status, t.priority,
    t.category, t.category_id, t.is_major, t.requester_id, t.assignee_id, t.assignment_group_id,
    t.version, t.created_at, t.updated_at, t.ai_triage,
    u.display_name  AS requester_name,
    a.display_name  AS assignee_name,
    ag.name         AS assignment_group_name,
    c.name          AS category_name,
    sg.name         AS suggested_group_name,
    (SELECT count(*)::int FROM ticket ch WHERE ch.tenant_id = t.tenant_id AND ch.parent_id = t.id) AS child_count
  FROM ticket t
  JOIN app_user u ON u.tenant_id = t.tenant_id AND u.id = t.requester_id
  LEFT JOIN app_user a ON a.tenant_id = t.tenant_id AND a.id = t.assignee_id
  LEFT JOIN assignment_group ag ON ag.tenant_id = t.tenant_id AND ag.id = t.assignment_group_id
  LEFT JOIN catalog_category c ON c.tenant_id = t.tenant_id AND c.id = t.category_id
  LEFT JOIN assignment_group sg ON sg.tenant_id = t.tenant_id
        AND sg.id::text = COALESCE(t.ai_triage -> 'assignmentGroupId' ->> 'value', t.ai_triage -> 'assignmentGroup' ->> 'id')
  WHERE t.tenant_id = current_setting('app.tenant_id')::uuid`;

/** Adapts a pg client to the small Tx port the SLA engine uses. */
const asTx = (client: PoolClient): Tx => ({
  query: async (sql, params) => (await client.query(sql, params as unknown[])).rows,
});

@Injectable()
export class TicketsService {
  constructor(
    @Inject('DATABASE') private readonly db: Database,
    private readonly sla: SlaService,
    private readonly metrics: MetricsService,
    @InjectQueue('ai') private readonly aiQueue: Queue,
  ) {}

  private readonly logger = new LoggerService(TicketsService.name);

  private run<T>(actor: Actor, fn: (tx: PoolClient) => Promise<T>): Promise<T> {
    return this.db.withTenant(actor.tenantId, fn, { actorId: actor.id, roles: actor.roles });
  }

  async listQueue(actor: Actor, queue: string, openOnly = true): Promise<TicketWithDetails[]> {
    return this.run(actor, async (tx) => {
      const params: unknown[] = [];
      let where = '';

      // End users only ever see their own tickets, whatever queue they ask for.
      if (!isStaff(actor)) {
        params.push(actor.id);
        where += ` AND t.requester_id = $${params.length}::uuid`;
      } else {
        switch (queue) {
          case 'mine':
            params.push(actor.id);
            where += ` AND t.assignee_id = $${params.length}::uuid`;
            break;
          case 'unassigned':
            where += ` AND t.assignee_id IS NULL`;
            break;
          case 'major':
            where += ` AND t.is_major = true`;
            break;
          case 'all':
            break;
          case 'my-groups':
          default:
            params.push(actor.id);
            where += ` AND (
              t.assignee_id = $${params.length}::uuid
              OR t.assignment_group_id IN (
                SELECT gm.group_id FROM group_member gm
                 WHERE gm.tenant_id = t.tenant_id AND gm.user_id = $${params.length}::uuid)
              OR (t.assignee_id IS NULL AND t.status IN ('new', 'assigned'))
            )`;
            break;
        }
      }

      if (openOnly) {
        params.push(OPEN_STATUSES);
        where += ` AND t.status = ANY($${params.length}::text[])`;
      }

      const result = await tx.query(`${TICKET_SELECT}${where} ORDER BY t.priority, t.created_at LIMIT 500`, params);
      return this.withSla(tx, result.rows);
    });
  }

  async createTicket(actor: Actor, input: NewTicket): Promise<TicketWithDetails> {
    const staff = isStaff(actor);
    // End users raise tickets for themselves only and cannot route them.
    if (!staff && (input.requesterId && input.requesterId !== actor.id)) {
      throw new BadRequestException('You can only raise tickets for yourself');
    }
    const routed = staff ? input : { ...input, assignmentGroupId: undefined, assigneeId: undefined, channel: 'portal' as const };

    const ticket = await this.run(actor, async (tx) => {
      const status = routed.assigneeId || routed.assignmentGroupId ? 'assigned' : 'new';
      // number, priority (impact x urgency matrix), and version are set by the ticket_before_write trigger.
      const inserted = await tx.query(
        `INSERT INTO ticket (tenant_id, type, status, title, description, impact, urgency, category, category_id,
                             requester_id, assignment_group_id, assignee_id, channel)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6,
                 COALESCE($7, (SELECT lower(name) FROM catalog_category
                                 WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = $8::uuid)),
                 $8, $9, $10, $11, $12)
         RETURNING id, type, priority, impact, urgency, category, channel, number`,
        [
          routed.type,
          status,
          routed.title.trim(),
          routed.description?.trim() ?? '',
          routed.impact ?? 3,
          routed.urgency ?? 3,
          routed.category ?? null,
          routed.categoryId ?? null,
          routed.requesterId ?? actor.id,
          routed.assignmentGroupId ?? null,
          routed.assigneeId ?? null,
          routed.channel ?? (staff ? 'phone' : 'portal'),
        ],
      );
      const row = inserted.rows[0];

      const policies = await this.sla.policiesFor(asTx(tx), {
        type: row.type,
        priority: row.priority,
        impact: row.impact,
        urgency: row.urgency,
        category: row.category,
        channel: row.channel,
      });
      await this.sla.startForTicket(asTx(tx), actor.tenantId, row.id, policies);

      // Outbox: committed with the ticket, relayed to rules and notifications.
      await tx.query(
        `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
         VALUES (current_setting('app.tenant_id')::uuid, 'ticket.created', 'ticket', $1, $2)`,
        [row.id, JSON.stringify({ number: row.number, type: row.type, priority: row.priority, createdBy: actor.id, slaPolicies: policies.map((p) => p.id) })],
      );
      return this.load(tx, actor, row.id);
    });

    this.metrics.recordTicketCreated(ticket.type, ticket.priority, actor.tenantId);
    // AI triage and clustering run on the worker queue after commit, never in the request.
    if (process.env.OPENAI_API_KEY && ticket.type === 'incident') {
      const data = { tenantId: actor.tenantId, ticketId: ticket.id };
      await this.aiQueue
        .addBulk([
          { name: 'triage', data, opts: { jobId: `triage.${ticket.id}`, attempts: 3, backoff: { type: 'exponential', delay: 5000 } } },
          { name: 'cluster', data, opts: { jobId: `cluster.${ticket.id}`, delay: 30_000 } },
        ])
        .catch((e) => this.logger.warn('Could not enqueue AI jobs', { ticketId: ticket.id, error: (e as Error).message }));
    }
    return ticket;
  }

  /** Choices for the new-ticket form. */
  async formOptions(actor: Actor) {
    return this.run(actor, async (tx) => {
      const categories = await tx.query(
        `SELECT id, name FROM catalog_category WHERE tenant_id = current_setting('app.tenant_id')::uuid ORDER BY sort_order, name`,
      );
      const groups = isStaff(actor)
        ? await tx.query(
            `SELECT id, name FROM assignment_group WHERE tenant_id = current_setting('app.tenant_id')::uuid ORDER BY name`,
          )
        : { rows: [] };
      return { categories: categories.rows, groups: groups.rows };
    });
  }

  async getTicket(actor: Actor, ticketId: string): Promise<TicketWithDetails> {
    return this.run(actor, (tx) => this.load(tx, actor, ticketId));
  }

  async getActivity(actor: Actor, ticketId: string): Promise<Activity[]> {
    return this.run(actor, async (tx) => {
      await this.load(tx, actor, ticketId); // 404 / visibility check
      const result = await tx.query(
        `SELECT tc.id, tc.is_internal, tc.body, tc.created_at AS at, u.display_name AS author
           FROM ticket_comment tc
           LEFT JOIN app_user u ON u.tenant_id = tc.tenant_id AND u.id = tc.author_id
          WHERE tc.ticket_id = $1 AND tc.tenant_id = current_setting('app.tenant_id')::uuid
            AND ($2::boolean OR NOT tc.is_internal)
          ORDER BY tc.created_at DESC`,
        [ticketId, isStaff(actor)],
      );
      return result.rows.map((r: any) => ({
        id: r.id,
        kind: r.is_internal ? 'work_note' : 'comment',
        author: r.author || 'System',
        body: r.body,
        at: new Date(r.at).toISOString(),
      }));
    });
  }

  async addComment(actor: Actor, ticketId: string, body: string, internal: boolean): Promise<Activity> {
    if (internal && !isStaff(actor)) {
      throw new BadRequestException('Only agents can add internal work notes');
    }
    return this.run(actor, async (tx) => {
      const ticket = await this.load(tx, actor, ticketId);
      const result = await tx.query(
        `INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body, is_internal)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4)
         RETURNING id, body, is_internal, created_at,
                   (SELECT display_name FROM app_user WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = $2) AS author`,
        [ticketId, actor.id, body, internal],
      );
      await this.emit(tx, 'ticket.commented', ticketId, {
        actorId: actor.id,
        commentId: result.rows[0].id,
        internal,
        excerpt: body.slice(0, 280),
      });
      // The first public reply from an agent stops the response clock.
      if (!internal && isStaff(actor) && actor.id !== ticket.requester_id) {
        await this.sla.onFirstResponse(asTx(tx), ticketId);
      }
      const r = result.rows[0];
      return {
        id: r.id,
        kind: r.is_internal ? 'work_note' : 'comment',
        author: r.author || 'System',
        body: r.body,
        at: new Date(r.created_at).toISOString(),
      };
    });
  }

  async transition(actor: Actor, ticketId: string, to: TicketStatus, version: number, note?: string): Promise<TicketWithDetails> {
    return this.run(actor, async (tx) => {
      const current = await tx.query(
        `SELECT id, status, version, priority, type FROM ticket
          WHERE id = $1 AND tenant_id = current_setting('app.tenant_id')::uuid FOR UPDATE`,
        [ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) throw new NotFoundException('Ticket not found');
      if (ticket.version !== version) {
        throw new ConflictException('The ticket was changed by someone else. Reload and try again.');
      }
      const from = ticket.status as TicketStatus;
      if (!VALID_TRANSITIONS[from]?.includes(to)) {
        throw new BadRequestException(`Invalid transition from ${from} to ${to}`);
      }

      // version and updated_at are maintained by the ticket_before_write trigger.
      await tx.query(
        `UPDATE ticket
            SET status = $1,
                assignee_id = CASE WHEN $1 = 'in_progress' AND assignee_id IS NULL THEN $3::uuid ELSE assignee_id END,
                closed_at = CASE WHEN $1 IN ('closed', 'cancelled') THEN now() ELSE NULL END
          WHERE id = $2 AND tenant_id = current_setting('app.tenant_id')::uuid`,
        [to, ticketId, actor.id],
      );

      if (note) {
        await tx.query(
          `INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body, is_internal)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, true)`,
          [ticketId, actor.id, note],
        );
      }

      await this.sla.onTicketStatusChanged(asTx(tx), actor.tenantId, ticketId, from, to);
      await this.emit(tx, 'ticket.status_changed', ticketId, { actorId: actor.id, from, to, note: note ? note.slice(0, 280) : undefined });
      this.metrics.recordTicketTransition(from, to, actor.tenantId);
      return this.load(tx, actor, ticketId);
    });
  }

  async acceptTriage(actor: Actor, ticketId: string, version: number): Promise<TicketWithDetails> {
    return this.run(actor, async (tx) => {
      const current = await tx.query(
        `SELECT id, version, ai_triage FROM ticket
          WHERE id = $1 AND tenant_id = current_setting('app.tenant_id')::uuid FOR UPDATE`,
        [ticketId],
      );
      const ticket = current.rows[0];
      if (!ticket) throw new NotFoundException('Ticket not found');
      if (ticket.version !== version) {
        throw new ConflictException('The ticket was changed by someone else. Reload and try again.');
      }

      const triage = ticket.ai_triage;
      if (!triage || triage.source === 'none' || triage.applied) {
        throw new BadRequestException('No triage suggestion to apply');
      }

      // TriageService stores { assignmentGroupId: { value } }; older rows may use { assignmentGroup: { id } }.
      const groupId = triage.assignmentGroupId?.value ?? triage.assignmentGroup?.id ?? null;
      await tx.query(
        `UPDATE ticket
            SET category = COALESCE($1, category),
                assignment_group_id = COALESCE($2::uuid, assignment_group_id),
                status = CASE WHEN status = 'new' AND $2::uuid IS NOT NULL THEN 'assigned' ELSE status END,
                ai_triage = jsonb_set(ai_triage, '{applied}', 'true')
          WHERE id = $3 AND tenant_id = current_setting('app.tenant_id')::uuid`,
        [triage.category?.value ?? null, groupId, ticketId],
      );
      if (triage.source === 'knn' || triage.source === 'llm') {
        this.metrics.recordTriageApplied(triage.source, actor.tenantId);
      }
      return this.load(tx, actor, ticketId);
    });
  }

  /** Checks for recent changes affecting a CI (used by ITOM ChangeLookup). */
  async recentChangeCheck(actor: Actor, ciId?: string, sinceIso?: string) {
    const sinceDate = sinceIso ? new Date(sinceIso) : new Date(Date.now() - 4 * 3_600_000);
    const cutoff = Number.isNaN(sinceDate.getTime()) ? new Date(Date.now() - 4 * 3_600_000) : sinceDate;
    return this.run(actor, async (tx) => {
      const { rows } = await tx.query(
        `SELECT t.id, t.number, t.title, t.status, t.updated_at, ci.name AS ci_name
           FROM ticket t
           LEFT JOIN ticket_ci tc ON tc.tenant_id = t.tenant_id AND tc.ticket_id = t.id
           LEFT JOIN config_item ci ON ci.tenant_id = tc.tenant_id AND ci.id = tc.ci_id
          WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
            AND t.type = 'change'
            AND t.updated_at >= $1
            AND t.status IN ('in_progress', 'resolved', 'closed')
          ORDER BY t.updated_at DESC
          LIMIT 50`,
        [cutoff.toISOString()],
      );
      const needle = (ciId || '').trim().toLowerCase();
      const matching = rows.filter((r: any) => {
        if (!needle) return true;
        const ciName = String(r.ci_name || '').toLowerCase();
        const title = String(r.title || '').toLowerCase();
        return ciName === needle || title.includes(needle);
      });
      return {
        changed: matching.length > 0,
        ci_id: ciId || null,
        since: cutoff.toISOString(),
        changes: matching.map((r: any) => ({
          id: r.id,
          number: r.number,
          title: r.title,
          status: r.status,
          ci: r.ci_name,
          updatedAt: r.updated_at,
        })),
      };
    });
  }

  /**
   * Pre-CAB collision check: compares a change ticket's target CIs, overlapping
   * scheduled changes/freezes in PostgreSQL, and ITOM live service blast radius.
   */
  async checkChangeCollisions(actor: Actor, ticketId: string) {
    return this.run(actor, async (tx) => {
      const ticket = await this.load(tx, actor, ticketId);
      const ciRes = await tx.query(
        `SELECT ci.id, ci.name, ci.environment, ci.criticality
           FROM ticket_ci tc
           JOIN config_item ci ON ci.tenant_id = tc.tenant_id AND ci.id = tc.ci_id
          WHERE tc.tenant_id = current_setting('app.tenant_id')::uuid AND tc.ticket_id = $1`,
        [ticketId],
      );
      const changeRes = await tx.query(
        `SELECT cd.risk_level, cd.planned_window,
                lower(cd.planned_window) AS win_start, upper(cd.planned_window) AS win_end
           FROM change_detail cd
          WHERE cd.tenant_id = current_setting('app.tenant_id')::uuid AND cd.ticket_id = $1`,
        [ticketId],
      );
      const freezes = await tx.query(
        `SELECT id, name, period::text AS period
           FROM change_freeze
          WHERE tenant_id = current_setting('app.tenant_id')::uuid
            AND period && COALESCE($1::tstzrange, tstzrange(now(), now() + interval '2 hours'))`,
        [changeRes.rows[0]?.planned_window ?? null],
      );
      const overlappingChanges = await tx.query(
        `SELECT t.id, t.number, t.title, t.status, cd.risk_level
           FROM change_detail cd
           JOIN ticket t ON t.tenant_id = cd.tenant_id AND t.id = cd.ticket_id
          WHERE cd.tenant_id = current_setting('app.tenant_id')::uuid
            AND t.id <> $1
            AND t.status IN ('new', 'assigned', 'in_progress')
            AND ($2::tstzrange IS NULL OR cd.planned_window && $2::tstzrange)
          LIMIT 25`,
        [ticketId, changeRes.rows[0]?.planned_window ?? null],
      );

      const targetCis: string[] = ciRes.rows.map((r: any) => String(r.name));
      if (targetCis.length === 0) {
        const m = ticket.title.match(/\b(db-orders|ci-db|ci-api|ci-web|app-cart|app-pay|svc-checkout|redis-session)\b/i);
        if (m) targetCis.push(m[1].toLowerCase());
      }

      const blastRadius: Array<{ service: string; ciId: string; impacted: unknown }> = [];
      const orchUrl = (process.env.ITOM_ORCHESTRATOR_URL ?? '').replace(/\/$/, '');
      if (orchUrl && targetCis.length > 0) {
        const headers: Record<string, string> = { 'X-Tenant-ID': process.env.ITOM_TENANT_ID || 'default' };
        if (process.env.ITOM_API_KEY) headers['X-API-Key'] = process.env.ITOM_API_KEY;
        try {
          const svcRes = await fetch(`${orchUrl}/v1/services`, { headers, signal: AbortSignal.timeout(2500) });
          if (svcRes.ok) {
            const body = (await svcRes.json()) as { data?: { services?: string[] }; services?: string[] };
            const services = body.services ?? body.data?.services ?? [];
            for (const svc of services) {
              for (const ci of targetCis) {
                const brRes = await fetch(
                  `${orchUrl}/v1/services/${encodeURIComponent(svc)}/blast-radius?ci_id=${encodeURIComponent(ci)}`,
                  { headers, signal: AbortSignal.timeout(2500) },
                );
                if (brRes.ok) {
                  const br = await brRes.json();
                  blastRadius.push({ service: svc, ciId: ci, impacted: br });
                }
              }
            }
          }
        } catch {
          // Non-fatal if ITOM orchestrator is unreachable during local dev
        }
      }

      const hasFreeze = freezes.rows.length > 0;
      const hasOverlap = overlappingChanges.rows.length > 0;
      const collisionRisk = hasFreeze ? 'high' : hasOverlap || blastRadius.length > 0 ? 'medium' : 'low';
      return {
        ticketId: ticket.id,
        number: ticket.number,
        targetCis,
        collisionRisk,
        activeFreezes: freezes.rows,
        overlappingChanges: overlappingChanges.rows,
        itomBlastRadius: blastRadius,
      };
    });
  }

  // ------------------------------------------------------------ internals --

  /** Outbox row in the caller's transaction: published by the relay only if this commits. */
  private async emit(tx: PoolClient, type: string, ticketId: string, payload: Record<string, unknown>) {
    await tx.query(
      `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
       VALUES (current_setting('app.tenant_id')::uuid, $1, 'ticket', $2, $3)`,
      [type, ticketId, JSON.stringify(payload)],
    );
  }

  private async load(tx: PoolClient, actor: Actor, ticketId: string): Promise<TicketWithDetails> {
    const params: unknown[] = [ticketId];
    let where = ' AND t.id = $1';
    if (!isStaff(actor)) {
      params.push(actor.id);
      where += ' AND t.requester_id = $2';
    }
    const result = await tx.query(`${TICKET_SELECT}${where}`, params);
    if (result.rows.length === 0) throw new NotFoundException('Ticket not found');
    const [ticket] = await this.withSla(tx, result.rows);
    return ticket;
  }

  private async withSla(tx: PoolClient, rows: any[]): Promise<TicketWithDetails[]> {
    const views = await this.sla.viewsForTickets(asTx(tx), rows.map((r) => r.id));
    return rows.map((row) => this.mapTicket(row, views.get(row.id) ?? null));
  }

  private mapTicket(row: any, sla: SlaView | null): TicketWithDetails {
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      number: row.number,
      type: row.type,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      category: row.category,
      category_id: row.category_id,
      category_name: row.category_name,
      is_major: row.is_major,
      child_count: row.child_count ?? 0,
      requester_id: row.requester_id,
      requester_name: row.requester_name,
      assignee_id: row.assignee_id,
      assignee_name: row.assignee_name,
      assignment_group_id: row.assignment_group_id,
      assignment_group_name: row.assignment_group_name,
      version: row.version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      sla,
      ai_triage: this.mapTriage(row.ai_triage, row.suggested_group_name),
    };
  }

  /** Normalise the stored suggestion to the shape the workspace renders. */
  private mapTriage(raw: any, groupName: string | null): TriageSuggestionView | null {
    if (!raw) return null;
    const groupVote = raw.assignmentGroupId ?? null;
    const legacy = raw.assignmentGroup ?? raw.assignment_group ?? null;
    let assignmentGroup: TriageSuggestionView['assignmentGroup'] = null;
    if (groupVote?.value) {
      assignmentGroup = { id: groupVote.value, name: groupName ?? 'Unknown group', confidence: groupVote.confidence ?? 0 };
    } else if (legacy?.id) {
      assignmentGroup = { id: legacy.id, name: legacy.name ?? groupName ?? 'Unknown group', confidence: legacy.confidence ?? 0 };
    }
    return {
      source: raw.source ?? 'none',
      category: raw.category ?? null,
      assignmentGroup,
      confidence: raw.confidence ?? 0,
      evidence: raw.evidence ?? [],
      applied: !!raw.applied,
    };
  }
}
