import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { TriageService, IncidentClusterService } from './triage.service';
import { DeflectionService } from './deflection.service';
import { AiController } from './ai.controller';
import { AiProcessor } from './ai.processor';
import { SlaModule, PgDb } from '../sla/sla.module';
import { AI_CACHE, DisabledEmbedder, EMBEDDER, LLM_CLASSIFIER, MemoryCache, OpenAiEmbedder } from './providers';

/**
 * The AI services are plain classes that depend on small ports, so they are
 * wired with factories here (Nest cannot infer interface-typed dependencies).
 * They share the tenant-scoped transaction runner (PgDb) with the SLA engine.
 */
@Module({
  imports: [SlaModule, BullModule.registerQueue({ name: 'ai' })],
  controllers: [AiController],
  providers: [
    {
      provide: EMBEDDER,
      useFactory: (config: ConfigService) => {
        const key = config.get<string>('OPENAI_API_KEY');
        if (!key) return new DisabledEmbedder();
        return new OpenAiEmbedder(
          key,
          config.get<string>('EMBEDDING_MODEL') || 'text-embedding-3-small',
          parseInt(config.get<string>('EMBEDDING_DIMENSIONS') || '1536', 10),
          config.get<string>('OPENAI_BASE_URL') || undefined,
        );
      },
      inject: [ConfigService],
    },
    { provide: AI_CACHE, useFactory: () => new MemoryCache() },
    // No LLM fallback is configured by default: triage then relies on nearest neighbours only.
    { provide: LLM_CLASSIFIER, useValue: null },
    {
      provide: TriageService,
      useFactory: (db: PgDb, embedder, llm) => new TriageService(db, embedder, llm),
      inject: [PgDb, EMBEDDER, LLM_CLASSIFIER],
    },
    {
      provide: IncidentClusterService,
      useFactory: (db: PgDb) => new IncidentClusterService(db),
      inject: [PgDb],
    },
    {
      provide: DeflectionService,
      useFactory: (db: PgDb, embedder, cache) => new DeflectionService(db, embedder, cache),
      inject: [PgDb, EMBEDDER, AI_CACHE],
    },
    AiProcessor,
  ],
  exports: [TriageService, IncidentClusterService, DeflectionService],
})
export class AiModule {}
