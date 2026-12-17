import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';
import { DatabaseModule } from './database.module';
import { TicketsProcessor } from './tickets.processor';

@Module({
  imports: [
    DatabaseModule,
    BullModule.registerQueue({ name: 'tickets' }),
  ],
  controllers: [TicketsController],
  providers: [TicketsService, TicketsProcessor],
  exports: [TicketsService],
})
export class TicketsModule {}
