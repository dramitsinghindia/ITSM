import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller';
import { DatabaseHealthIndicator } from './indicators/database.health';
import { RedisHealthIndicator } from './indicators/redis.health';
import { SlaHealthIndicator } from './indicators/sla.health';
import { SlaMetricsReporter } from './sla-metrics.reporter';
import { DatabaseModule } from '../tickets/database.module';
import { MetricsModule } from '../common/metrics/metrics.module';

@Module({
  imports: [
    TerminusModule,
    DatabaseModule,
    MetricsModule,
  ],
  controllers: [HealthController],
  providers: [
    DatabaseHealthIndicator,
    RedisHealthIndicator,
    SlaHealthIndicator,
    SlaMetricsReporter,
  ],
})
export class HealthModule {}