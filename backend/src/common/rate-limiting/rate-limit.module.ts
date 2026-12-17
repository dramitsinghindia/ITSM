import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            name: 'default',
            ttl: config.get('RATE_LIMIT_TTL') || 60000, // 1 minute
            limit: config.get('RATE_LIMIT_DEFAULT') || 100,
          },
          {
            name: 'auth',
            ttl: 60000, // 1 minute
            limit: config.get('RATE_LIMIT_AUTH') || 10,
          },
          {
            name: 'ai',
            ttl: 60000,
            limit: config.get('RATE_LIMIT_AI') || 20,
          },
        ],
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
  exports: [ThrottlerModule],
})
export class RateLimitModule {}