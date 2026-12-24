import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { EscalationAdminService } from './escalation-admin.service';
import { EscalationAdminController, EscalationController } from './escalation.controller';
import { EscalationConsumer, EscalationService } from './escalation.service';

@Module({
  imports: [NotificationModule],
  controllers: [EscalationController, EscalationAdminController],
  providers: [EscalationService, EscalationConsumer, EscalationAdminService],
  exports: [EscalationConsumer],
})
export class EscalationModule {}
