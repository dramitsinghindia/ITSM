import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TriageService } from './triage.service';
import { DeflectionService } from './deflection.service';
import { AiController } from './ai.controller';
import { AiProcessor } from './ai.processor';
import { DatabaseModule } from '../tickets/database.module';

@Module({
  imports: [
    DatabaseModule,
    BullModule.registerQueue({ name: 'ai' }),
  ],
  controllers: [AiController],
  providers: [TriageService, DeflectionService, AiProcessor],
  exports: [TriageService, DeflectionService],
})
export class AiModule {}
