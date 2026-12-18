import { Module } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { ChatChannel, EmailChannel } from './channels';
import { LoggerModule } from '../common/logging/logger.module';
import { MetricsModule } from '../common/metrics/metrics.module';

@Module({
  imports: [LoggerModule, MetricsModule],
  controllers: [NotificationController],
  providers: [NotificationService, ChatChannel, EmailChannel],
  exports: [NotificationService, ChatChannel, EmailChannel],
})
export class NotificationModule {}