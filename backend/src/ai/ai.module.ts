import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TriageService, IncidentClusterService } from './triage.service';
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
  providers: [TriageService, IncidentClusterService, DeflectionService, AiProcessor],
  exports: [TriageService, IncidentClusterService, DeflectionService],
})
export class AiModule {}
