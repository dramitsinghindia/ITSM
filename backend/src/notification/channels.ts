/**
 * Outbound notification channels. Each is a no-op when not configured, so a
 * local stack works without SMTP or chat webhooks.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import { LoggerService } from '../common/logging/logger.service';

const TIMEOUT_MS = 5000;

async function postJson(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Webhook responded ${res.status}`);
}

@Injectable()
export class ChatChannel {
  private readonly logger = new LoggerService(ChatChannel.name);
  private readonly slackUrl?: string;
  private readonly teamsUrl?: string;

  constructor(config: ConfigService) {
    this.slackUrl = config.get<string>('SLACK_WEBHOOK_URL') || undefined;
    this.teamsUrl = config.get<string>('TEAMS_WEBHOOK_URL') || undefined;
  }

  get configured(): boolean {
    return !!(this.slackUrl || this.teamsUrl);
  }

  /** Posts to every configured chat webhook; throws if any delivery fails (so the relay retries). */
  async send(text: string): Promise<string[]> {
    const sent: string[] = [];
    if (this.slackUrl) {
      await postJson(this.slackUrl, { text });
      sent.push('slack');
    }
    if (this.teamsUrl) {
      // Incoming-webhook "MessageCard" shape, accepted by Teams connectors and Workflows.
      await postJson(this.teamsUrl, { '@type': 'MessageCard', '@context': 'https://schema.org/extensions', text });
      sent.push('teams');
    }
    if (sent.length) this.logger.log('Chat notification sent', { channels: sent });
    return sent;
  }
}

@Injectable()
export class EmailChannel {
  private readonly logger = new LoggerService(EmailChannel.name);
  private readonly transport: Transporter | null;
  private readonly from: string;

  constructor(config: ConfigService) {
    const host = config.get<string>('SMTP_HOST');
    this.from = config.get<string>('SMTP_FROM') || 'ITSM <no-reply@itsm.local>';
    this.transport = host
      ? nodemailer.createTransport({
          host,
          port: parseInt(config.get<string>('SMTP_PORT') || '587', 10),
          secure: config.get<string>('SMTP_SECURE') === 'true',
          auth: config.get<string>('SMTP_USER') ? { user: config.get<string>('SMTP_USER'), pass: config.get<string>('SMTP_PASS') } : undefined,
          connectionTimeout: TIMEOUT_MS,
          greetingTimeout: TIMEOUT_MS,
          socketTimeout: 10_000,
        })
      : null;
  }

  get configured(): boolean {
    return this.transport !== null;
  }

  async send(to: string[], subject: string, text: string): Promise<boolean> {
    if (!this.transport || to.length === 0) return false;
    await this.transport.sendMail({ from: this.from, to: to.join(', '), subject, text });
    this.logger.log('Email sent', { recipients: to.length, subject });
    return true;
  }
}
