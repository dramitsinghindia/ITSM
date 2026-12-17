import { Injectable, Inject } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

export type TicketStatus =
  | 'new'
  | 'assigned'
  | 'in_progress'
  | 'pending_customer'
  | 'pending_vendor'
  | 'resolved'
  | 'closed'
  | 'cancelled';

export interface Ticket {
  id: string;
  tenant_id: string;
  number: string;
  type: 'incident' | 'request' | 'problem' | 'change';
  title: string;
  description: string;
  status: TicketStatus;
  priority: 1 | 2 | 3 | 4 | 5;
  category_id: string | null;
  is_major: boolean;
  child_count: number;
  requester_id: string;
  assignee_id: string | null;
  assignment_group_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface TicketWithDetails extends Ticket {
  requester_name: string;
  assignee_name: string | null;
  assignment_group_name: string | null;
  category_name: string | null;
  sla: SlaView | null;
  ai_triage: TriageSuggestion | null;
}

export interface SlaView {
  metric: 'response' | 'resolution';
  state: 'running' | 'paused' | 'met' | 'breached';
  breached: boolean;
  due_at: string | null;
  warn_at: { 75: string | null; 90: string | null };
  remaining_ms: number;
}

export interface TriageSuggestion {
  source: 'knn' | 'llm' | 'none';
  category: { value: string; confidence: number } | null;
  assignment_group: { id: string; name: string; confidence: number } | null;
  confidence: number;
  evidence: string[];
  applied: boolean;
}

export interface Activity {
  id: string;
  kind: 'comment' | 'work_note' | 'status' | 'sla' | 'system';
  author: string;
  body: string;
  at: string;
}

export interface QueueOptions {
  queue: string;
  openOnly?: boolean;
  userId?: string;
}

@Injectable()
export class TicketsService {
  constructor(@Inject('DATABASE') private readonly db: any) {}

  async listQueue(queue: string, userId: string = '00000000-0000-0000-0000-000000000001', openOnly: boolean = true): Promise<TicketWithDetails[]> {
    const tenantId = this.extractTenantId(userId);
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const result = await this.buildQueueQuery(tx, queue, userId, openOnly);
      return result.rows.map(this.mapTicket);
    }, userId);
  }

  private extractTenantId(userId: string): string {
    return '00000000-0000-0000-0000-000000000001';
  }

  private async buildQueueQuery(tx: PoolClient, queue: string, userId: string, openOnly: boolean = true) {
    const openStatuses = "('new', 'assigned', 'in_progress', 'pending_customer', 'pending_vendor')";
    const baseQuery = `
      SELECT
        t.*,
        u.display_name as requester_name,
        a.display_name as assignee_name,
        ag.name as assignment_group_name,
        c.name as category_name
      FROM ticket t
      JOIN app_user u ON u.id = t.requester_id
      LEFT JOIN app_user a ON a.id = t.assignee_id
      LEFT JOIN assignment_group ag ON ag.id = t.assignment_group_id
      LEFT JOIN catalog_category c ON c.id = t.category_id
      WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
    `;

    let whereClause = '';
    let params: any[] = [];
    switch (queue) {
      case 'mine':
        whereClause = ' AND t.assignee_id = $1::uuid';
        params = [userId];
        break;
      case 'unassigned':
        whereClause = ' AND t.assignee_id IS NULL AND t.status IN (\'new\', \'assigned\')';
        break;
      case 'major':
        whereClause = ' AND t.is_major = true';
        break;
      case 'all':
        whereClause = '';
        break;
      case 'my-groups':
      default:
        whereClause = ` AND (
          t.assignee_id = $1::uuid
          OR t.assignment_group_id IN (SELECT group_id FROM group_member WHERE user_id = $1::uuid AND tenant_id = current_setting('app.tenant_id')::uuid)
          OR t.assignee_id IS NULL AND t.status IN ('new', 'assigned')
        )`;
        params = [userId];
        break;
    }

    if (openOnly) {
      whereClause += ` AND t.status IN ${openStatuses}`;
    }

    return tx.query(baseQuery + whereClause, params);
  }

  private mapTicket(row: any): TicketWithDetails {
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      number: row.number,
      type: row.type,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      category_id: row.category_id,
      is_major: row.is_major,
      child_count: row.child_count,
      requester_id: row.requester_id,
      assignee_id: row.assignee_id,
      assignment_group_id: row.assignment_group_id,
      version: row.version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      requester_name: row.requester_name,
      assignee_name: row.assignee_name,
      assignment_group_name: row.assignment_group_name,
      category_name: row.category_name,
      sla: row.sla,
      ai_triage: row.ai_triage,
    };
  }

  async getActivity(ticketId: string): Promise<Activity[]> {
    const tenantId = this.extractTenantId(ticketId);
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const result = await tx.query(
        `SELECT
           tc.id,
           tc.is_internal,
           tc.body,
           tc.created_at as at,
           u.display_name as author
         FROM ticket_comment tc
         LEFT JOIN app_user u ON u.id = tc.author_id
         WHERE tc.ticket_id = $1 AND tc.tenant_id = current_setting('app.tenant_id')::uuid
         ORDER BY tc.created_at DESC`,
        [ticketId]
      );
      return result.rows.map((r: any) => ({
        id: r.id,
        kind: r.is_internal ? 'work_note' : 'comment',
        author: r.author || 'System',
        body: r.body,
        at: r.at.toISOString(),
      }));
    });
  }

  async addComment(ticketId: string, body: string, internal: boolean, userId: string): Promise<Activity> {
    const tenantId = this.extractTenantId(userId);
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const result = await tx.query(
        `INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body, is_internal)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4)
         RETURNING id, author_id, body, is_internal, created_at`,
        [ticketId, userId, body, internal]
      );
      const r = result.rows[0];
      return { id: r.id, kind: 'comment', author: r.author_id, body: r.body, at: r.created_at.toISOString() };
    });
  }

  async transition(
    ticketId: string,
    to: TicketStatus,
    version: number,
    note?: string,
    userId: string = '00000000-0000-0000-0000-000000000001'
  ): Promise<TicketWithDetails> {
    const tenantId = this.extractTenantId(userId);
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const current = await tx.query(
        `SELECT * FROM ticket WHERE id = $1 AND version = $2`,
        [ticketId, version]
      );
      if (current.rows.length === 0) {
        throw new Error('Ticket not found or version mismatch');
      }

      const ticket = current.rows[0];
      const validTransitions: Record<TicketStatus, TicketStatus[]> = {
        new: ['assigned', 'cancelled'],
        assigned: ['in_progress', 'cancelled'],
        in_progress: ['assigned', 'pending_customer', 'pending_vendor', 'resolved', 'cancelled'],
        pending_customer: ['in_progress', 'resolved', 'cancelled'],
        pending_vendor: ['in_progress', 'cancelled'],
        resolved: ['in_progress', 'closed'],
        closed: [],
        cancelled: [],
      };

      if (!validTransitions[ticket.status].includes(to)) {
        throw new Error(`Invalid transition from ${ticket.status} to ${to}`);
      }

      await tx.query(
        `UPDATE ticket SET status = $1, version = version + 1, updated_at = NOW() WHERE id = $2`,
        [to, ticketId]
      );

      if (note) {
        await tx.query(
          `INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body, is_internal)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, true)`,
          [ticketId, userId, note]
        );
      }

      const updated = await tx.query(`SELECT * FROM ticket WHERE id = $1`, [ticketId]);
      return this.mapTicket(updated.rows[0]);
    });
  }

  async acceptTriage(ticketId: string, version: number, userId: string = '00000000-0000-0000-0000-000000000001'): Promise<TicketWithDetails> {
    const tenantId = this.extractTenantId(userId);
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const current = await tx.query(
        `SELECT * FROM ticket WHERE id = $1 AND version = $2`,
        [ticketId, version]
      );
      if (current.rows.length === 0) {
        throw new Error('Ticket not found or version mismatch');
      }

      const ticket = current.rows[0];
      if (!ticket.ai_triage || ticket.ai_triage.source === 'none' || ticket.ai_triage.applied) {
        throw new Error('No triage suggestion to apply');
      }

      const triage = ticket.ai_triage;
      await tx.query(
        `UPDATE ticket
         SET category_id = $1, assignment_group_id = $2, ai_triage = jsonb_set(ai_triage, '{applied}', 'true'),
             version = version + 1, updated_at = NOW()
         WHERE id = $3`,
        [triage.category?.value || null, triage.assignment_group?.id || null, ticketId]
      );

      const updated = await tx.query(`SELECT * FROM ticket WHERE id = $1`, [ticketId]);
      return this.mapTicket(updated.rows[0]);
    });
  }

  async getTicketStream(queue: string): Promise<ReadableStream> {
    const encoder = new TextEncoder();
    let interval: NodeJS.Timeout;

    const stream = new ReadableStream({
      start(controller) {
        const send = (data: any) => {
          controller.enqueue(encoder.encode(`event: ticket\ndata: ${JSON.stringify(data)}\n\n`));
        };

        send({ type: 'connected', queue });

        interval = setInterval(async () => {
        }, 30000);
      },
      cancel() {
        if (interval) clearInterval(interval);
      },
    });

    return stream;
  }
}
