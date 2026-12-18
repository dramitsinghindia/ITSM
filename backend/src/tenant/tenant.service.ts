import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { Pool } from 'pg';
import { LoggerService } from '../common/logging/logger.service';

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

/** Platform-level tenant administration (table: tenant(id, slug, name, settings, created_at)). */
@Injectable()
export class TenantService {
  private readonly logger: LoggerService;

  constructor(@Inject('PG_POOL') private readonly pool: Pool) {
    this.logger = new LoggerService(TenantService.name);
  }

  async createTenant(data: { name: string; slug: string; settings?: Record<string, unknown> }): Promise<Tenant> {
    if (!SLUG.test(data.slug)) {
      throw new BadRequestException('slug must be 3-40 characters of a-z, 0-9 and -');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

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

      await client.query('COMMIT');
      this.logger.log('Tenant created', { tenantId: tenant.id, name: data.name });
      return this.mapTenant(tenant);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async getTenant(tenantId: string): Promise<Tenant | null> {
    const result = await this.pool.query(`SELECT * FROM tenant WHERE id = $1`, [tenantId]);
    return result.rows[0] ? this.mapTenant(result.rows[0]) : null;
  }

  async getTenantBySlug(slug: string): Promise<Tenant | null> {
    const result = await this.pool.query(`SELECT * FROM tenant WHERE slug = $1`, [slug]);
    return result.rows[0] ? this.mapTenant(result.rows[0]) : null;
  }

  async updateTenant(
    tenantId: string,
    data: Partial<{ name: string; slug: string; settings: Record<string, unknown> }>,
  ): Promise<Tenant> {
    if (data.slug !== undefined && !SLUG.test(data.slug)) {
      throw new BadRequestException('slug must be 3-40 characters of a-z, 0-9 and -');
    }
    const result = await this.pool.query(
      `UPDATE tenant SET name = COALESCE($2, name), slug = COALESCE($3, slug),
              settings = COALESCE($4::jsonb, settings)
        WHERE id = $1 RETURNING *`,
      [tenantId, data.name ?? null, data.slug ?? null, data.settings ? JSON.stringify(data.settings) : null],
    );
    if (result.rows.length === 0) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    return this.mapTenant(result.rows[0]);
  }

  async listTenants(): Promise<Tenant[]> {
    const result = await this.pool.query(`SELECT * FROM tenant ORDER BY created_at DESC`);
    return result.rows.map((r) => this.mapTenant(r));
  }

  async deleteTenant(tenantId: string): Promise<void> {
    const result = await this.pool.query(`DELETE FROM tenant WHERE id = $1 RETURNING id`, [tenantId]);
    if (result.rows.length === 0) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    this.logger.log('Tenant deleted', { tenantId });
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
