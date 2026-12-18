import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { createClient, RedisClientType } from 'redis';
import { ConfigService } from '@nestjs/config';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class RedisHealthIndicator extends HealthIndicator {
  private readonly logger: LoggerService;
  private client: RedisClientType | null = null;

  constructor(private readonly config: ConfigService) {
    super();
    this.logger = new LoggerService(RedisHealthIndicator.name);
  }

  private async getClient(): Promise<RedisClientType> {
    if (this.client?.isOpen) return this.client;
    
    this.client = createClient({
      socket: {
        host: this.config.get('REDIS_HOST') || 'localhost',
        port: parseInt(this.config.get('REDIS_PORT') || '6379', 10),
      },
      password: this.config.get('REDIS_PASSWORD') || undefined,
    });
    
    // Without an error listener a dropped Redis connection crashes the process.
    this.client.on('error', (err) => this.logger.warn('Redis health client error', { error: err.message }));
    await this.client.connect();
    return this.client;
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      const client = await this.getClient();
      const start = Date.now();
      
      await client.ping();
      const latency = Date.now() - start;

      const info = await client.info('memory');
      const usedMemory = this.parseMemoryInfo(info);

      const result = this.getStatus(key, true, {
        latency: `${latency}ms`,
        memory: usedMemory,
      });

      return result;
    } catch (e) {
      this.logger.error('Redis health check failed', e);
      throw new HealthCheckError('Redis connection failed', this.getStatus(key, false, { error: e.message }));
    }
  }

  private parseMemoryInfo(info: string): { used: string; peak: string } {
    const lines = info.split('\r\n');
    let used = '0', peak = '0';
    for (const line of lines) {
      if (line.startsWith('used_memory_human:')) used = line.split(':')[1];
      if (line.startsWith('used_memory_peak_human:')) peak = line.split(':')[1];
    }
    return { used, peak };
  }

  async onModuleDestroy() {
    if (this.client?.isOpen) {
      await this.client.quit();
    }
  }
}