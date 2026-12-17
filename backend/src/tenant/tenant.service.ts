import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { LoggerService } from '../common/logging/logger.service';

export interface Tenant {
  id: string;
  name: string;
  domain: string;
  settings: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class TenantService {
  private readonly logger: LoggerService;

  constructor(@Inject('PG_POOL') private readonly pool: Pool) {
    this.logger = new LoggerService(TenantService.name);
  }

  async createTenant(data: {
    name: string;
    domain: string;
    settings?: Record<string, unknown>;
  }): Promise<Tenant> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const tenantResult = await client.query(
        `INSERT INTO tenant (name, domain, settings)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [data.name, data.domain, JSON.stringify(data.settings || {})]
      );

      const tenant = tenantResult.rows[0];

      // Create default business calendar
      await client.query(
        `INSERT INTO business_calendar (tenant_id, name, timezone, week, holidays)
         VALUES ($1, 'Default', 'UTC', '{}', '{}')`,
        [tenant.id]
      );

      // Create default SLA policies
      await client.query(
        `INSERT INTO sla_policy (tenant_id, name, calendar_id, metric, target_minutes, warn_thresholds, conditions)
         SELECT $1, name, id, 'response', 30, ARRAY[75, 90], '{"priority": 1}'
         FROM business_calendar WHERE tenant_id = $1 AND name = 'Default'`,
        [tenant.id]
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
    const result = await this.pool.query(
      `SELECT * FROM tenant WHERE id = $1`,
      [tenantId]
    );
    return result.rows[0] ? this.mapTenant(result.rows[0]) : null;
  }

  async getTenantByDomain(domain: string): Promise<Tenant | null> {
    const result = await this.pool.query(
      `SELECT * FROM tenant WHERE domain = $1`,
      [domain]
    );
    return result.rows[0] ? this.mapTenant(result.rows[0]) : null;
  }

  async updateTenant(
    tenantId: string,
    data: Partial<{ name: string; domain: string; settings: Record<string, unknown> }>
  ): Promise<Tenant> {
    const result = await this.pool.query(
      `UPDATE tenant SET name = COALESCE($2, name), domain = COALESCE($3, domain),
       settings = COALESCE($4, settings), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [tenantId, data.name, data.domain, data.settings ? JSON.stringify(data.settings) : null]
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
    const result = await this.pool.query(
      `DELETE FROM tenant WHERE id = $1 RETURNING id`,
      [tenantId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    this.logger.log('Tenant deleted', { tenantId });
  }

  private mapTenant(row: any): Tenant {
    return {
      id: row.id,
      name: row.name,
      domain: row.domain,
      settings: row.settings || {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}