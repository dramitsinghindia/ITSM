import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../tickets/database.module';
import { ChatChannel, EmailChannel } from '../notification/channels';
import { LoggerService } from '../common/logging/logger.service';
import { LiveUpdatesService } from './live-updates.service';
import { NOTIFYING_EVENTS, Notifications, TicketContext, notificationsFor } from './notification-rules';
import { TicketContextLoader } from './ticket-context';
import type { EventConsumer, OutboxEvent } from './types';

/**
 * Resolves an event to its ticket and notifications once, shared by the
 * notification consumers (a small bounded memo; events are processed once).
 */
@Injectable()
export class EventNotifications {
  private readonly memo = new Map<string, Promise<{ ticket: TicketContext; notes: Notifications } | null>>();

  constructor(private readonly loader: TicketContextLoader) {}

  for(event: OutboxEvent) {
    if (event.entityType !== 'ticket' || !NOTIFYING_EVENTS.has(event.type)) return Promise.resolve(null);
    let hit = this.memo.get(event.id);
    if (!hit) {
      hit = this.loader.load(event.tenantId, event.entityId).then((ticket) => (ticket ? { ticket, notes: notificationsFor(event, ticket) } : null));
      // Do not cache failures: a retry must load again.
      hit.catch(() => this.memo.delete(event.id));
      this.memo.set(event.id, hit);
      if (this.memo.size > 500) this.memo.delete(this.memo.keys().next().value as string);
    }
    return hit;
  }

  emails(tenantId: string, userIds: string[]) {
    return this.loader.emails(tenantId, userIds);
  }
}

@Injectable()
export class InAppConsumer implements EventConsumer {
  readonly name = 'in_app';
  private readonly logger = new LoggerService(InAppConsumer.name);

  constructor(
    @Inject('DATABASE') private readonly db: Database,
    private readonly notifications: EventNotifications,
    private readonly live: LiveUpdatesService,
  ) {}

  handles(type: string) {
    return NOTIFYING_EVENTS.has(type);
  }

  async handle(event: OutboxEvent) {
    const resolved = await this.notifications.for(event);
    if (!resolved || resolved.notes.inApp.length === 0) return;
    const recipients = new Set<string>();
    await this.db.withTenant(event.tenantId, async (tx) => {
      for (const msg of resolved.notes.inApp) {
        for (const userId of msg.userIds) {
          // Idempotent per (event, recipient): a retried event never notifies twice.
          await tx.query(
            `INSERT INTO in_app_notification (tenant_id, user_id, ticket_id, title, body, event_id)
             VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)
             ON CONFLICT (event_id, user_id) WHERE event_id IS NOT NULL DO NOTHING`,
            [userId, resolved.ticket.id, msg.title, msg.body.slice(0, 2000), event.id],
          );
          recipients.add(userId);
        }
      }
    });
    // Tell the recipients' open browsers to refresh their bell. Best effort.
    await this.live
      .publish({ tenantId: event.tenantId, kind: 'notification', type: event.type, ticketId: resolved.ticket.id, userIds: [...recipients] })
      .catch((e) => this.logger.warn('Could not publish notification signal', { error: (e as Error).message }));
  }
}

@Injectable()
export class ChatConsumer implements EventConsumer {
  readonly name = 'chat';

  constructor(
    @Inject('DATABASE') private readonly db: Database,
    private readonly notifications: EventNotifications,
    private readonly chat: ChatChannel,
  ) {}

  handles(type: string) {
    return this.chat.configured && NOTIFYING_EVENTS.has(type);
  }

  async handle(event: OutboxEvent) {
    const resolved = await this.notifications.for(event);
    if (!resolved?.notes.chat) return;
    const channels = await this.chat.send(resolved.notes.chat);
    await logDelivery(this.db, event, resolved.ticket.id, null, resolved.notes.chat, channels);
  }
}

@Injectable()
export class EmailConsumer implements EventConsumer {
  readonly name = 'email';

  constructor(
    @Inject('DATABASE') private readonly db: Database,
    private readonly notifications: EventNotifications,
    private readonly email: EmailChannel,
  ) {}

  handles(type: string) {
    return this.email.configured && NOTIFYING_EVENTS.has(type);
  }

  async handle(event: OutboxEvent) {
    const resolved = await this.notifications.for(event);
    if (!resolved) return;
    for (const mail of resolved.notes.email) {
      const to = await this.notifications.emails(event.tenantId, mail.userIds);
      if (await this.email.send(to, mail.subject, mail.text)) {
        await logDelivery(this.db, event, resolved.ticket.id, null, mail.subject, ['email']);
      }
    }
  }
}

/** Pushes "this ticket changed" to open workspaces so they refresh without polling. */
@Injectable()
export class LiveConsumer implements EventConsumer {
  readonly name = 'live';
  private readonly logger = new LoggerService(LiveConsumer.name);

  constructor(
    private readonly live: LiveUpdatesService,
    private readonly loader: TicketContextLoader,
  ) {}

  handles(type: string) {
    return type.startsWith('ticket.') || type.startsWith('sla.') || type.startsWith('major_incident.');
  }

  async handle(event: OutboxEvent) {
    if (event.entityType !== 'ticket') return;
    const ticket = await this.loader.load(event.tenantId, event.entityId);
    try {
      await this.live.publish({
        tenantId: event.tenantId,
        kind: 'ticket',
        type: event.type,
        ticketId: event.entityId,
        requesterId: ticket?.requesterId,
      });
    } catch (e) {
      // A late "refresh" signal is worthless, so a failure is logged rather than retried.
      this.logger.warn('Could not publish live update', { eventId: event.id, error: (e as Error).message });
    }
  }
}

async function logDelivery(db: Database, event: OutboxEvent, ticketId: string, userId: string | null, subject: string, channels: string[]) {
  if (channels.length === 0) return;
  await db.withTenant(event.tenantId, (tx) =>
    tx.query(
      `INSERT INTO notification_log (tenant_id, ticket_id, user_id, subject, channels, status, event_id)
       VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, 'sent', $5)`,
      [ticketId, userId, subject.slice(0, 500), JSON.stringify(channels), event.id],
    ),
  );
}
