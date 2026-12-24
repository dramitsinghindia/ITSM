/**
 * Who is told what, for each event. Pure functions: the consumers load the
 * ticket context and deliver; everything decided here is unit-tested.
 */
import type { OutboxEvent } from './types';

export interface TicketContext {
  id: string;
  number: string;
  title: string;
  type: string;
  status: string;
  /** HR and security cases: no ticket text may appear in messages. */
  restricted?: boolean;
  priority: number;
  requesterId: string;
  assigneeId: string | null;
  assignmentGroupName: string | null;
  /** Members of the ticket's assignment group. */
  groupMemberIds: string[];
}

export interface InAppMessage {
  userIds: string[];
  title: string;
  body: string;
}

export interface Notifications {
  inApp: InAppMessage[];
  /** Posted to the tenant's Slack / Teams channels. */
  chat: string | null;
  email: Array<{ userIds: string[]; subject: string; text: string }>;
}

const STATUS_LABEL: Record<string, string> = {
  new: 'New',
  assigned: 'Assigned',
  in_progress: 'In progress',
  pending_customer: 'Waiting for you',
  pending_vendor: 'Waiting for a supplier',
  resolved: 'Resolved',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

const uniq = (ids: Array<string | null | undefined>, except: Array<string | null | undefined> = []) =>
  [...new Set(ids.filter((id): id is string => !!id))].filter((id) => !except.includes(id));

/** The people working a ticket: its assignee, or the whole group while unassigned. */
const workers = (t: TicketContext) => (t.assigneeId ? [t.assigneeId] : t.groupMemberIds);

const label = (t: TicketContext) => `${t.number} (P${t.priority}) ${t.title}`;

export function notificationsFor(event: OutboxEvent, t: TicketContext): Notifications {
  const out: Notifications = { inApp: [], chat: null, email: [] };
  const p = event.payload ?? {};
  const actor = p.actorId ?? p.createdBy ?? null;
  const excerpt = t.restricted ? 'Open the ticket to read it.' : String(p.excerpt ?? '');

  switch (event.type) {
    case 'ticket.created': {
      const to = uniq(workers(t), [actor]);
      if (to.length) {
        out.inApp.push({ userIds: to, title: `New ticket ${t.number}`, body: `${t.title} (P${t.priority})${t.assignmentGroupName ? ` for ${t.assignmentGroupName}` : ''}` });
        if (t.assigneeId && t.assigneeId !== actor) {
          out.email.push({ userIds: [t.assigneeId], subject: `[${t.number}] assigned to you: ${t.title}`, text: `${label(t)} has been assigned to you.` });
        }
      }
      if (t.priority <= 2) out.chat = `:rotating_light: New P${t.priority} ${t.type}: ${t.number} ${t.title}${t.assignmentGroupName ? ` → ${t.assignmentGroupName}` : ''}`;
      break;
    }

    case 'ticket.status_changed': {
      const status = STATUS_LABEL[p.to] ?? p.to;
      const to = uniq([t.requesterId], [actor]);
      if (to.length) {
        out.inApp.push({ userIds: to, title: `${t.number} is now ${status}`, body: t.title });
        if (p.to === 'resolved' || p.to === 'pending_customer') {
          out.email.push({
            userIds: to,
            subject: `[${t.number}] ${status}: ${t.title}`,
            text: p.to === 'resolved' ? `Your ticket ${t.number} has been resolved. Reply if the problem is not fixed.` : `We need more information from you on ${t.number}.`,
          });
        }
      }
      // Someone reopened or handed the ticket back to the queue: tell the workers.
      if (p.to === 'assigned' || (p.from === 'resolved' && p.to === 'in_progress')) {
        const w = uniq(workers(t), [actor]);
        if (w.length) out.inApp.push({ userIds: w, title: `${t.number} needs attention`, body: `${t.title} moved to ${status}` });
      }
      break;
    }

    case 'ticket.commented': {
      if (p.internal) {
        // Work notes go to the other people working the ticket, never the requester.
        const w = uniq(workers(t), [actor, t.requesterId]);
        if (w.length) out.inApp.push({ userIds: w, title: `Work note on ${t.number}`, body: excerpt });
      } else if (actor === t.requesterId) {
        const w = uniq(workers(t), [actor]);
        if (w.length) out.inApp.push({ userIds: w, title: `Customer replied on ${t.number}`, body: excerpt });
      } else {
        const to = uniq([t.requesterId], [actor]);
        if (to.length) {
          out.inApp.push({ userIds: to, title: `New reply on ${t.number}`, body: excerpt });
          out.email.push({ userIds: to, subject: `[${t.number}] New reply: ${t.title}`, text: excerpt });
        }
      }
      break;
    }

    case 'sla.warning': {
      const w = uniq(workers(t));
      const what = p.metric === 'response' ? 'first response' : 'resolution';
      if (w.length) out.inApp.push({ userIds: w, title: `${t.number}: ${p.threshold}% of ${what} SLA used`, body: t.title });
      if (t.priority <= 2 && Number(p.threshold) >= 90) out.chat = `:warning: ${label(t)}: ${p.threshold}% of the ${what} SLA used`;
      break;
    }

    case 'sla.breached': {
      const what = p.metric === 'response' ? 'first response' : 'resolution';
      const w = uniq([t.assigneeId, ...t.groupMemberIds]);
      if (w.length) {
        out.inApp.push({ userIds: w, title: `SLA breached: ${t.number}`, body: `${what} target missed on ${t.title}` });
        out.email.push({ userIds: w, subject: `[${t.number}] SLA breached (${what})`, text: `${label(t)} has breached its ${what} SLA. Immediate action required.` });
      }
      out.chat = `:red_circle: SLA breached (${what}): ${label(t)}`;
      break;
    }

    case 'ticket.escalated': {
      // The escalation engine has already worked out who; see src/escalation.
      const to = uniq(p.recipients ?? []);
      const why = [p.reason, t.restricted ? null : p.note].filter(Boolean).join('. Reason: ');
      if (to.length) {
        out.inApp.push({ userIds: to, title: `Escalation: ${t.number}`, body: `${why}. ${t.title}` });
        out.email.push({ userIds: to, subject: `[${t.number}] Escalation level ${p.level}: ${t.title}`, text: `${why}.\n\n${label(t)}\n\nOpen the ticket and choose "I have this" to stop further alerts.` });
      }
      if (t.priority <= 2) out.chat = `:arrow_double_up: Escalation level ${p.level}: ${label(t)}. ${why}`;
      break;
    }

    case 'major_incident.declared': {
      out.chat = `:fire: Major incident declared: ${label(t)} (${p.children ?? '?'} related incidents)`;
      const w = uniq(workers(t));
      if (w.length) out.inApp.push({ userIds: w, title: `Major incident ${t.number}`, body: t.title });
      break;
    }
  }
  return out;
}

/** Event types that can produce a notification (others are skipped without loading anything). */
export const NOTIFYING_EVENTS = new Set([
  'ticket.created',
  'ticket.status_changed',
  'ticket.commented',
  'sla.warning',
  'sla.breached',
  'ticket.escalated',
  'major_incident.declared',
]);
