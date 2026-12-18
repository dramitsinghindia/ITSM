import { Injectable, Inject, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { LoggerService } from '../common/logging/logger.service';
import { Database, PROVISIONING_POOL } from '../tickets/database.module';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  settings: Record<string, unknown>;
  createdAt: Date;
}

const SLUG = /^[a-z0-9-]{3,40}$/;

const ALWAYS_ON_WEEK = JSON.stringify(
  Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: '00:00', end: '24:00' }]])),
);

/**
 * Tenant administration.
 *
 * Reading and configuring the caller's own tenant runs as the application role
 * under RLS. Creating and deleting tenants are platform operations: they need a
 * separate provisioning role (PG_PROVISIONING_USER) and are refused without it.
 */
@Injectable()
export class TenantService {
  private readonly logger: LoggerService;

  constructor(
    @Inject('DATABASE') private readonly db: Database,
    @Inject(PROVISIONING_POOL) private readonly provisioning: Pool | null,
  ) {
    this.logger = new LoggerService(TenantService.name);
  }

  async getOwnTenant(tenantId: string): Promise<Tenant> {
    return this.db.withTenant(tenantId, async (tx) => {
      const result = await tx.query(`SELECT * FROM tenant WHERE id = current_setting('app.tenant_id')::uuid`);
      if (!result.rows[0]) throw new NotFoundException('Tenant not found');
      return this.mapTenant(result.rows[0]);
    });
  }

  async updateOwnTenant(tenantId: string, data: Partial<{ name: string; settings: Record<string, unknown> }>): Promise<Tenant> {
    return this.db.withTenant(tenantId, async (tx) => {
      const result = await tx.query(
        `UPDATE tenant SET name = COALESCE($1, name), settings = COALESCE($2::jsonb, settings)
          WHERE id = current_setting('app.tenant_id')::uuid RETURNING *`,
        [data.name ?? null, data.settings ? JSON.stringify(data.settings) : null],
      );
      if (!result.rows[0]) throw new NotFoundException('Tenant not found');
      return this.mapTenant(result.rows[0]);
    });
  }

  async createTenant(data: { name: string; slug: string; settings?: Record<string, unknown> }): Promise<Tenant> {
    if (!SLUG.test(data.slug)) {
      throw new BadRequestException('slug must be 3-40 characters of a-z, 0-9 and -');
    }
    return this.provision(async (client) => {
      const tenantResult = await client.query(
        `INSERT INTO tenant (name, slug, settings) VALUES ($1, $2, $3) RETURNING *`,
        [data.name, data.slug, JSON.stringify(data.settings || {})],
      );
      const tenant = tenantResult.rows[0];

      // Default 24x7 calendar and a basic incident SLA so new tickets get clocks.
      const calendar = await client.query(
        `INSERT INTO business_calendar (tenant_id, name, timezone, week)
         VALUES ($1, 'Default 24x7', 'UTC', $2) RETURNING id`,
        [tenant.id, ALWAYS_ON_WEEK],
      );
      await client.query(
        `INSERT INTO sla_policy (tenant_id, name, ticket_type, metric, target_minutes, calendar_id, warn_thresholds)
         VALUES ($1, 'Default incident response', 'incident', 'response', 240, $2, '{75,90}'),
                ($1, 'Default incident resolution', 'incident', 'resolution', 2880, $2, '{75,90}')`,
        [tenant.id, calendar.rows[0].id],
      );
      this.logger.log('Tenant created', { tenantId: tenant.id, name: data.name });
      return this.mapTenant(tenant);
    });
  }

  async deleteTenant(tenantId: string): Promise<void> {
    await this.provision(async (client) => {
      const result = await client.query(`DELETE FROM tenant WHERE id = $1 RETURNING id`, [tenantId]);
      if (result.rows.length === 0) {
        throw new NotFoundException(`Tenant ${tenantId} not found`);
      }
    });
    this.logger.log('Tenant deleted', { tenantId });
  }

  private async provision<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.provisioning) {
      throw new ForbiddenException('Tenant provisioning is disabled on this API (PG_PROVISIONING_USER is not set)');
    }
    const client = await this.provisioning.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  private mapTenant(row: any): Tenant {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      settings: row.settings || {},
      createdAt: row.created_at,
    };
  }
}
