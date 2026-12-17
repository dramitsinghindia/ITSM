import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerModule } from '@nestjs/throttler';
import { TicketsModule } from './tickets/tickets.module';
import { SlaModule } from './sla/sla.module';
import { AiModule } from './ai/ai.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { LoggerModule } from './common/logging/logger.module';
import { RateLimitModule } from './common/rate-limiting/rate-limit.module';
import { MetricsModule } from './common/metrics/metrics.module';
import { NotificationModule } from './notification/notification.module';
import { TenantModule } from './tenant/tenant.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    TerminusModule,
    ThrottlerModule.forRoot({
      throttlers: [
        {
          name: 'default',
          ttl: parseInt(process.env.RATE_LIMIT_TTL || '60000', 10),
          limit: parseInt(process.env.RATE_LIMIT_DEFAULT || '100', 10),
        },
        {
          name: 'auth',
          ttl: 60000,
          limit: parseInt(process.env.RATE_LIMIT_AUTH || '10', 10),
        },
        {
          name: 'ai',
          ttl: 60000,
          limit: parseInt(process.env.RATE_LIMIT_AI || '20', 10),
        },
      ],
    }),
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        password: process.env.REDIS_PASSWORD || undefined,
      },
    }),
    LoggerModule,
    RateLimitModule,
    MetricsModule,
    AuthModule,
    TicketsModule,
    SlaModule,
    AiModule,
    HealthModule,
    NotificationModule,
    TenantModule,
  ],
})
export class AppModule {}