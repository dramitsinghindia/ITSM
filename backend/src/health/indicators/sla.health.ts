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

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      // Check for overdue SLA instances
      const result = await this.pool.query(`
        SELECT 
          COUNT(*) FILTER (WHERE state = 'running' AND NOT breached AND due_at < NOW() - INTERVAL '5 minutes') as overdue,
          COUNT(*) FILTER (WHERE state = 'running' AND due_at < NOW() + INTERVAL '1 hour') as due_soon,
          COUNT(*) FILTER (WHERE state = 'breached') as breached,
          COUNT(*) as total
        FROM sla_instance
        WHERE state IN ('running', 'breached')
      `);

      const stats = result.rows[0];
      const overdue = parseInt(stats.overdue, 10);
      const dueSoon = parseInt(stats.due_soon, 10);
      const breached = parseInt(stats.breached, 10);

      // Health is degraded if there are overdue SLAs (stuck timers)
      const isHealthy = overdue === 0;

      const details = {
        overdue,
        dueSoon,
        breached,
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