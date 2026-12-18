import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class SlaHealthIndicator extends HealthIndicator {
  private readonly logger: LoggerService;

  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
  ) {
    super();
    this.logger = new LoggerService(SlaHealthIndicator.name);
  }

  private async asWorker(sql: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE itsm_worker');
      const result = await client.query(sql);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      // Overdue clocks are counted across tenants as itsm_worker, whose only cross-tenant
      // policy is SELECT on running SLA instances. As itsm_app without a tenant, RLS
      // would hide every row and the check would always pass.
      const result = await this.asWorker(`
        SELECT 
          COUNT(*) FILTER (WHERE state = 'running' AND NOT breached AND due_at < NOW() - INTERVAL '5 minutes') as overdue,
          COUNT(*) FILTER (WHERE state = 'running' AND due_at < NOW() + INTERVAL '1 hour') as due_soon,
          COUNT(*) as total
        FROM sla_instance
        WHERE state = 'running'
      `);

      const stats = result.rows[0];
      const overdue = parseInt(stats.overdue, 10);
      const dueSoon = parseInt(stats.due_soon, 10);

      // Health is degraded if there are overdue SLAs (stuck timers)
      const isHealthy = overdue === 0;

      const details = {
        overdue,
        dueSoon,
        total: parseInt(stats.total, 10),
      };

      const resultStatus = this.getStatus(key, isHealthy, details);

      if (!isHealthy) {
        this.logger.warn('SLA health check: overdue instances detected', details);
        throw new HealthCheckError(`${overdue} overdue SLA instances`, resultStatus);
      }

      return resultStatus;
    } catch (e) {
      if (e instanceof HealthCheckError) throw e;
      this.logger.error('SLA health check failed', e);
      throw new HealthCheckError('SLA health check failed', this.getStatus(key, false, { error: e.message }));
    }
  }
}