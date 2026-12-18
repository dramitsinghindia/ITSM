import { Injectable, Inject } from '@nestjs/common';
import { Database } from '../tickets/database.module';
import { LoggerService } from '../common/logging/logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { ChatChannel, EmailChannel } from './channels';

export type NotificationChannel = 'email' | 'slack' | 'teams' | 'webhook' | 'in_app';

export interface NotificationPayload {
  tenantId: string;
  userId?: string;
  channels: NotificationChannel[];
  subject: string;
  body: string;
  htmlBody?: string;
  ticketId?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  templateId?: string;
  templateData?: Record<string, unknown>;
}

@Injectable()
export class NotificationService {
  private readonly logger: LoggerService;

  constructor(
    @Inject('DATABASE') private readonly db: Database,
    private readonly metrics: MetricsService,
    private readonly chat: ChatChannel,
    private readonly email: EmailChannel,
  ) {
    this.logger = new LoggerService(NotificationService.name);
  }

  /** Runs one statement in a tenant-scoped transaction (RLS applies). */
  private query(tenantId: string, sql: string, params: unknown[]) {
    return this.db.withTenant(tenantId, (tx) => tx.query(sql, params));
  }

  async sendNotification(payload: NotificationPayload): Promise<void> {
    const results: Array<{ channel: string; success: boolean; error?: string }> = [];

    for (const channel of payload.channels) {
      try {
        switch (channel) {
          case 'email':
            await this.sendEmail(payload);
            break;
          case 'slack':
            await this.sendSlack(payload);
            break;
          case 'teams':
            await this.sendTeams(payload);
            break;
          case 'webhook':
            await this.sendWebhook(payload);
            break;
          case 'in_app':
            await this.saveInApp(payload);
            break;
        }
        results.push({ channel, success: true });
      } catch (e) {
        this.logger.error(`Failed to send ${channel} notification`, e, {
          tenantId: payload.tenantId,
          ticketId: payload.ticketId,
        });
        results.push({ channel, success: false, error: e.message });
      }
    }

    // Log notification event
    await this.query(
      payload.tenantId,
      `INSERT INTO notification_log (tenant_id, ticket_id, user_id, subject, channels, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [
        payload.tenantId,
        payload.ticketId || null,
        payload.userId || null,
        payload.subject,
        JSON.stringify(results.map((r) => r.channel)),
        results.every((r) => r.success) ? 'sent' : 'partial',
      ]
    );

  }

  private async sendEmail(payload: NotificationPayload): Promise<void> {
    if (!this.email.configured) throw new Error('SMTP is not configured');
    if (!payload.userId) throw new Error('Email needs a userId');
    const { rows } = await this.query(
      payload.tenantId,
      `SELECT email FROM app_user WHERE tenant_id = current_setting('app.tenant_id')::uuid AND id = $1 AND active`,
      [payload.userId],
    );
    if (!rows[0]) throw new Error('Recipient not found');
    await this.email.send([rows[0].email], payload.subject, payload.body);
  }

  private async sendSlack(payload: NotificationPayload): Promise<void> {
    await this.sendChat(payload);
  }

  private async sendTeams(payload: NotificationPayload): Promise<void> {
    await this.sendChat(payload);
  }

  /** Slack and Teams share the tenant chat channel configuration. */
  private async sendChat(payload: NotificationPayload): Promise<void> {
    if (!this.chat.configured) throw new Error('No chat webhook is configured (SLACK_WEBHOOK_URL / TEAMS_WEBHOOK_URL)');
    await this.chat.send(`*${payload.subject}*\n${payload.body}`);
  }

  private async sendWebhook(_payload: NotificationPayload): Promise<void> {
    throw new Error('Generic webhook delivery is not configured');
  }

  private async saveInApp(payload: NotificationPayload): Promise<void> {
    if (!payload.userId) {
      // in_app_notification.user_id is NOT NULL: broadcast notifications have no in-app target.
      this.logger.warn('Skipping in-app notification without a recipient', { tenantId: payload.tenantId });
      return;
    }
    await this.query(
      payload.tenantId,
      `INSERT INTO in_app_notification (tenant_id, user_id, ticket_id, title, body, is_read, created_at)
       VALUES ($1, $2, $3, $4, $5, false, NOW())`,
      [
        payload.tenantId,
        payload.userId || null,
        payload.ticketId || null,
        payload.subject,
        payload.body,
      ]
    );
  }

  async listForUser(tenantId: string, userId: string, limit: number, unreadOnly: boolean) {
    const result = await this.query(
      tenantId,
      `SELECT id, title, body, is_read, read_at, ticket_id, created_at
         FROM in_app_notification
        WHERE tenant_id = $1 AND user_id = $2 AND ($3::boolean = false OR is_read = false)
        ORDER BY created_at DESC
        LIMIT $4`,
      [tenantId, userId, unreadOnly, limit],
    );
    return result.rows.map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      isRead: r.is_read,
      readAt: r.read_at,
      ticketId: r.ticket_id,
      createdAt: r.created_at,
    }));
  }

  async markRead(tenantId: string, userId: string, id: string): Promise<void> {
    await this.query(
      tenantId,
      `UPDATE in_app_notification SET is_read = true, read_at = COALESCE(read_at, now())
        WHERE id = $1 AND tenant_id = $2 AND user_id = $3`,
      [id, tenantId, userId],
    );
  }

  async notifySlaBreach(tenantId: string, ticketId: string, metric: string): Promise<void> {
    await this.sendNotification({
      tenantId,
      ticketId,
      channels: ['in_app', 'email'],
      subject: `SLA Breached: ${metric} deadline exceeded`,
      body: `Ticket ${ticketId} has breached its ${metric} SLA. Immediate action required.`,
      priority: 'urgent',
    });
  }

  async notifyTicketAssigned(
    tenantId: string,
    ticketId: string,
    assigneeId: string
  ): Promise<void> {
    await this.sendNotification({
      tenantId,
      userId: assigneeId,
      ticketId,
      channels: ['in_app', 'email'],
      subject: 'Ticket Assigned to You',
      body: `You have been assigned to ticket ${ticketId}.`,
      priority: 'medium',
    });
  }
}