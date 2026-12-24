import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../tickets/database.module';
import type { TicketContext } from './notification-rules';

/** Loads what the notification rules need about a ticket, inside its tenant (RLS applies). */
@Injectable()
export class TicketContextLoader {
  constructor(@Inject('DATABASE') private readonly db: Database) {}

  async load(tenantId: string, ticketId: string): Promise<TicketContext | null> {
    return this.db.withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT t.id, t.number, t.title, t.type::text AS type, t.status, t.priority, t.sensitivity,
                t.requester_id, t.assignee_id, ag.name AS group_name,
                COALESCE(array_agg(gm.user_id) FILTER (WHERE gm.user_id IS NOT NULL), '{}') AS members
           FROM ticket t
           LEFT JOIN assignment_group ag ON ag.tenant_id = t.tenant_id AND ag.id = t.assignment_group_id
           LEFT JOIN group_member gm ON gm.tenant_id = t.tenant_id AND gm.group_id = t.assignment_group_id
          WHERE t.tenant_id = current_setting('app.tenant_id')::uuid AND t.id = $1
          GROUP BY t.tenant_id, t.id, ag.name`,
        [ticketId],
      );
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        number: r.number,
        // Restricted (HR, security) tickets: messages leave the app, so they carry no content.
        title: r.sensitivity === 'restricted' ? 'Restricted ticket' : r.title,
        restricted: r.sensitivity === 'restricted',
        type: r.type,
        status: r.status,
        priority: r.priority,
        requesterId: r.requester_id,
        assigneeId: r.assignee_id,
        assignmentGroupName: r.group_name,
        groupMemberIds: r.members,
      };
    });
  }

  async emails(tenantId: string, userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    return this.db.withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT email FROM app_user
          WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = ANY($1::uuid[]) AND active`,
        [userIds],
      );
      return rows.map((r) => r.email);
    });
  }
}
