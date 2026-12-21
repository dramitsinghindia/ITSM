import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../tickets/database.module';
import { LoggerService } from '../common/logging/logger.service';
import type { EventConsumer, OutboxEvent } from './types';

/**
 * Bi-directional ITSM -> ITOM outbox consumer:
 * 1. Change transitions: automatically creates/deletes ITOM Maintenance Windows
 *    and toggles ITOM Change Freezes on high-risk active changes.
 * 2. Service requests in 'automation' / 'itom' categories: dispatches
 *    catalog fulfillment runs to the ITOM orchestrator.
 */
@Injectable()
export class ItomSyncConsumer implements EventConsumer {
  readonly name = 'itom-sync';
  private readonly logger = new LoggerService(ItomSyncConsumer.name);

  constructor(@Inject('DATABASE') private readonly db: Database) {}

  handles(eventType: string): boolean {
    return eventType === 'ticket.status_changed' || eventType === 'ticket.created';
  }

  async handle(event: OutboxEvent): Promise<void> {
    const pipelineUrl = (process.env.ITOM_PIPELINE_URL ?? '').replace(/\/$/, '');
    const orchestratorUrl = (process.env.ITOM_ORCHESTRATOR_URL ?? '').replace(/\/$/, '');
    if (!pipelineUrl && !orchestratorUrl) {
      return;
    }

    const toStatus = String(event.payload.to ?? '');
    const ticketId = event.entityId;
    const itomTenant = process.env.ITOM_TENANT_ID || 'default';
    const traceparent =
      typeof event.payload.traceparent === 'string' && event.payload.traceparent.trim()
        ? event.payload.traceparent.trim()
        : `00-${randomBytes(16).toString('hex')}-${randomBytes(8).toString('hex')}-01`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Tenant-ID': itomTenant,
      'Idempotency-Key': `itsm-outbox-${event.id}`,
      traceparent,
    };
    const apiKey = (process.env.ITOM_API_KEY ?? '').trim();
    if (apiKey) {
      headers['X-API-Key'] = apiKey;
    }

    const details = await this.db.withTenant(event.tenantId, async (tx) => {
      const ticketRes = await tx.query(
        `SELECT t.id, t.number, t.type::text AS type, t.status, t.title, t.category,
                cd.risk_level, cd.planned_window,
                COALESCE(array_agg(ci.name) FILTER (WHERE ci.name IS NOT NULL), '{}') AS ci_names
           FROM ticket t
           LEFT JOIN change_detail cd ON cd.tenant_id = t.tenant_id AND cd.ticket_id = t.id
           LEFT JOIN ticket_ci tc ON tc.tenant_id = t.tenant_id AND tc.ticket_id = t.id
           LEFT JOIN config_item ci ON ci.tenant_id = tc.tenant_id AND ci.id = tc.ci_id
          WHERE t.tenant_id = current_setting('app.tenant_id')::uuid AND t.id = $1
          GROUP BY t.tenant_id, t.id, cd.risk_level, cd.planned_window`,
        [ticketId],
      );
      return ticketRes.rows[0] as
        | {
            id: string;
            number: string;
            type: string;
            status: string;
            title: string;
            category: string | null;
            risk_level: string | null;
            ci_names: string[];
          }
        | undefined;
    });

    if (!details) return;

    const ciNames = Array.isArray(details.ci_names) ? details.ci_names.filter(Boolean) : [];
    const targetCi = ciNames[0] || this.inferCiFromTitle(details.title) || 'ci-db';

    if (details.type === 'change' && event.type === 'ticket.status_changed') {
      const windowId = `chg-${details.id}`;
      if (toStatus === 'in_progress') {
        if (pipelineUrl) {
          const endsAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
          await this.safeFetch(`${pipelineUrl}/v1/maintenance`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              window_id: windowId,
              ci_id: targetCi,
              reason: `${details.number}: ${details.title}`,
              starts_at: new Date().toISOString(),
              ends_at: endsAt,
            }),
          });
        }
        if (orchestratorUrl && details.risk_level === 'high') {
          await this.safeFetch(`${orchestratorUrl}/v1/change-freezes`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ci_id: targetCi, frozen: true }),
          });
        }
      } else if (toStatus === 'resolved' || toStatus === 'closed' || toStatus === 'cancelled') {
        if (pipelineUrl) {
          await this.safeFetch(`${pipelineUrl}/v1/maintenance/${encodeURIComponent(windowId)}`, {
            method: 'DELETE',
            headers,
          });
        }
        if (orchestratorUrl && details.risk_level === 'high') {
          await this.safeFetch(`${orchestratorUrl}/v1/change-freezes`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ci_id: targetCi, frozen: false }),
          });
        }
      }
    }

    // Automated fulfillment for approved service requests targeting infrastructure/ITOM
    if (
      details.type === 'request' &&
      event.type === 'ticket.status_changed' &&
      toStatus === 'in_progress' &&
      orchestratorUrl &&
      (details.category === 'automation' || details.category === 'itom')
    ) {
      await this.safeFetch(`${orchestratorUrl}/v1/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          runId: `req-${details.id}`,
          runbook: { id: 'rb3' },
          targetCi: { id: targetCi, environment: 'staging' },
          params: { cache: targetCi },
          triggeredBy: 'auto',
          groupId: details.number,
        }),
      });
    }
  }

  private inferCiFromTitle(title: string): string | null {
    const m = title.match(/\b(db-orders|ci-db|ci-api|ci-web|app-cart|app-pay|svc-checkout|redis-session)\b/i);
    return m ? m[1].toLowerCase() : null;
  }

  private async safeFetch(url: string, init: RequestInit): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      if (!res.ok) {
        this.logger.warn('ITOM sync HTTP non-OK response', { url, status: res.status });
        // Retry transient server/rate-limit errors via the outbox relay
        if (res.status >= 500 || res.status === 429) {
          throw new Error(`ITOM sync transient HTTP ${res.status} for ${url}`);
        }
      }
    } catch (err) {
      this.logger.warn('ITOM sync HTTP error', { url, error: (err as Error).message });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
