import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { TriageService, IncidentClusterService } from './triage.service';
import { DeflectionService } from './deflection.service';
import { ProblemMiningService } from './problem-mining.service';
import { ServiceRequestRouterService } from './service-request-router.service';
import { AuditArchivalService, FilesystemWormStorage, S3WormStorage } from './audit-archival.service';
import { PolicyEngineService } from './policy-engine.service';
import { SecretsManagerService, MemorySecretStore, VaultSecretStore, KmsSecretStore, EnvSecretStore } from './secrets-manager.service';
import { DrDrillsService } from './dr-drills.service';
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
    {
      provide: ProblemMiningService,
      useFactory: (db: PgDb) => new ProblemMiningService(db),
      inject: [PgDb],
    },
    {
      provide: ServiceRequestRouterService,
      useFactory: (db: PgDb) => new ServiceRequestRouterService(db),
      inject: [PgDb],
    },
    {
      provide: AuditArchivalService,
      useFactory: (db: PgDb) => {
        const wormDir = process.env.WORM_ARCHIVE_DIR || './data/worm-archives';
        const storage = process.env.WORM_STORAGE === 's3'
          ? new S3WormStorage(
              process.env.WORM_S3_BUCKET ?? 'itsm-audit',
              process.env.WORM_S3_ENDPOINT,
              process.env.WORM_S3_REGION ?? 'us-east-1',
              process.env.WORM_S3_ACCESS_KEY_ID,
              process.env.WORM_S3_SECRET_ACCESS_KEY,
            )
          : new FilesystemWormStorage(wormDir);
        return new AuditArchivalService(db, storage);
      },
      inject: [PgDb],
    },
    {
      provide: PolicyEngineService,
      useFactory: (db: PgDb) => new PolicyEngineService(db),
      inject: [PgDb],
    },
    {
      provide: SecretsManagerService,
      useFactory: (db: PgDb) => {
        const svc = new SecretsManagerService(
          db,
          (process.env.SECRETS_BACKEND as any) ?? 'memory',
          process.env.SPIFFE_TRUST_DOMAIN ? { trustDomain: process.env.SPIFFE_TRUST_DOMAIN } : undefined,
        );
        // Register additional backends if configured
        if (process.env.VAULT_ADDR && process.env.VAULT_TOKEN) {
          svc.registerStore('vault', new VaultSecretStore(
            process.env.VAULT_ADDR,
            process.env.VAULT_TOKEN,
            process.env.VAULT_MOUNT_PATH,
            process.env.VAULT_NAMESPACE,
          ));
        }
        if (process.env.KMS_KEY_ID) {
          svc.registerStore('kms', new KmsSecretStore(
            process.env.KMS_KEY_ID,
            process.env.KMS_REGION,
            process.env.KMS_ACCESS_KEY_ID,
            process.env.KMS_SECRET_ACCESS_KEY,
          ));
        }
        return svc;
      },
      inject: [PgDb],
    },
    {
      provide: DrDrillsService,
      useFactory: (db: PgDb) => new DrDrillsService(db),
      inject: [PgDb],
    },
    AiProcessor,
  ],
  exports: [TriageService, IncidentClusterService, DeflectionService, ProblemMiningService, ServiceRequestRouterService, AuditArchivalService, PolicyEngineService, SecretsManagerService, DrDrillsService],
})
export class AiModule {}
