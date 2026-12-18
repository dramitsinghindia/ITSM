import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';
import { TicketsProcessor } from './tickets.processor';
import { SlaModule } from '../sla/sla.module';

@Module({
  imports: [SlaModule, BullModule.registerQueue({ name: 'tickets' }, { name: 'ai' })],
  controllers: [TicketsController],
  providers: [TicketsService, TicketsProcessor],
  exports: [TicketsService],
})
export class TicketsModule {}
