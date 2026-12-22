import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { TerminusModule } from '@nestjs/terminus';
import { TicketsModule } from './tickets/tickets.module';
import { DatabaseModule } from './tickets/database.module';
import { SlaModule } from './sla/sla.module';
import { AiModule } from './ai/ai.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { LoggerModule } from './common/logging/logger.module';
import { RateLimitModule } from './common/rate-limiting/rate-limit.module';
import { MetricsModule } from './common/metrics/metrics.module';
import { NotificationModule } from './notification/notification.module';
import { TenantModule } from './tenant/tenant.module';
import { EventsModule } from './events/events.module';
import { AdminModule } from './admin/admin.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    TerminusModule,
    // Rate limiting (ThrottlerModule + global guard) is configured once, in RateLimitModule.
    RateLimitModule,
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        password: process.env.REDIS_PASSWORD || undefined,
      },
    }),
    DatabaseModule,
    LoggerModule,
    MetricsModule,
    AuthModule,
    TicketsModule,
    SlaModule,
    AiModule,
    HealthModule,
    NotificationModule,
    TenantModule,
    AdminModule,
    EventsModule,
  ],
})
export class AppModule {}
