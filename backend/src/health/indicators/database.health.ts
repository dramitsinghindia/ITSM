import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class DatabaseHealthIndicator extends HealthIndicator {
  private readonly logger: LoggerService;

  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
  ) {
    super();
    this.logger = new LoggerService(DatabaseHealthIndicator.name);
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const client = await this.pool.connect().catch((e) => {
      throw new HealthCheckError('Database connection failed', this.getStatus(key, false, { error: e.message }));
    });

    try {
      const start = Date.now();
      await client.query('SELECT 1');
      const latency = Date.now() - start;

      // Check connection pool health after releasing the connection
      client.release();

      const total = this.pool.totalCount;
      const idle = this.pool.idleCount;
      const waiting = this.pool.waitingCount;

      const isHealthy = waiting === 0 && idle >= 0; // Allow idle to be 0 (pool might be at min)

      const result = this.getStatus(key, isHealthy, {
        latency: `${latency}ms`,
        pool: { total, idle, waiting, available: idle - waiting },
      });

      if (!isHealthy) {
        throw new HealthCheckError('Database pool exhausted', result);
      }

      return result;
    } catch (e) {
      // Ensure client is released on error
      try { client.release(); } catch {}
      throw e;
    }
  }
}