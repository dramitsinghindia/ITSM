import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { ChatConsumer, EmailConsumer, EventNotifications, InAppConsumer, LiveConsumer } from './consumers';
import { ItomSyncConsumer } from './itom-sync.consumer';
import { EscalationConsumer } from '../escalation/escalation.service';
import { EscalationModule } from '../escalation/escalation.module';
import { LiveUpdatesService } from './live-updates.service';
import { OutboxAdminController } from './outbox-admin.controller';
import { OutboxRelayService } from './outbox-relay.service';
import { TicketContextLoader } from './ticket-context';
import { EVENT_CONSUMERS, EventConsumer } from './types';

/**
 * Event publishing: the outbox relay and its consumers. To react to events
 * somewhere new, implement EventConsumer and add it to EVENT_CONSUMERS.
 */
@Module({
  imports: [NotificationModule, EscalationModule],
  controllers: [OutboxAdminController],
  providers: [
    LiveUpdatesService,
    TicketContextLoader,
    EventNotifications,
    InAppConsumer,
    ChatConsumer,
    EmailConsumer,
    LiveConsumer,
    ItomSyncConsumer,
    {
      provide: EVENT_CONSUMERS,
      useFactory: (...consumers: EventConsumer[]) => consumers,
      inject: [InAppConsumer, ChatConsumer, EmailConsumer, LiveConsumer, ItomSyncConsumer, EscalationConsumer],
    },
    OutboxRelayService,
  ],
  exports: [LiveUpdatesService],
})
export class EventsModule {}
