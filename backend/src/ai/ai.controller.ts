import { Controller, Get, Post, Body, Query, Param, UseGuards, ParseUUIDPipe, HttpCode, HttpStatus, Delete, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsObject, IsOptional, IsString, IsNotEmpty, IsNumber, IsBoolean, IsDefined, Min, Max } from 'class-validator';
import { randomBytes, randomUUID } from 'node:crypto';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { TriageService, TriageSettings, DEFAULT_TRIAGE, IncidentClusterService } from './triage.service';
import { DeflectionService } from './deflection.service';
import { ProblemMiningService, DEFAULT_PROBLEM_MINING, ProblemMiningSettings } from './problem-mining.service';
import { ServiceRequestRouterService } from './service-request-router.service';
import { AuditArchivalService } from './audit-archival.service';
import { PolicyEngineService, PolicyInput } from './policy-engine.service';
import { SecretsManagerService, SecretBackend } from './secrets-manager.service';
import { DrDrillsService } from './dr-drills.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';

class TriageDto {
  @IsUuidFormat()
  ticketId!: string;

  @IsOptional()
  @IsObject()
  settings?: Partial<TriageSettings>;
}

class FeedbackDto {
  @IsUuidFormat()
  sessionId!: string;

  @IsIn(['viewed', 'solved', 'ticket_created'])
  outcome!: 'viewed' | 'solved' | 'ticket_created';

  @IsOptional()
  @IsUuidFormat()
  articleId?: string;

  @IsOptional()
  @IsUuidFormat()
  ticketId?: string;
}

class MineProblemsDto {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(365)
  lookbackDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(2)
  @Max(100)
  minClusterSize?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  minTextSimilarity?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  minSharedCis?: number;
}

class RouteServiceRequestDto {
  @IsString()
  @IsNotEmpty()
  text!: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsIn(['portal', 'email', 'slack', 'teams', 'api', 'monitoring', 'phone'])
  channel?: string;
}

class ArchiveTenantDto {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(5000)
  batchSize?: number;
}

class VerifyArchiveDto {
  @IsObject()
  manifest!: any;
}

class EvaluatePolicyDto {
  @IsDefined()
  policy!: string | object;

  @IsOptional()
  @IsIn(['rego', 'cedar', 'json'])
  language?: 'rego' | 'cedar' | 'json';

  @IsString()
  @IsNotEmpty()
  action!: string;

  @IsOptional()
  @IsObject()
  resource?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  environment?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  policyId?: string;

  @IsOptional()
  @IsString()
  policyName?: string;
}

class AuthorizeDto {
  @IsString()
  @IsNotEmpty()
  action!: string;

  @IsOptional()
  @IsObject()
  resource?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;
}

class EvaluateRulesDto {
  @IsString()
  @IsNotEmpty()
  triggerEvent!: string;

  @IsString()
  @IsNotEmpty()
  action!: string;

  @IsOptional()
  @IsObject()
  resource?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  environment?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;
}

class SetSecretDto {
  @IsString()
  @IsNotEmpty()
  path!: string;

  @IsString()
  value!: string;

  @IsOptional()
  @IsString()
  backend?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

class RotateSecretDto {
  /** Safe generator kind (no arbitrary code execution). */
  @IsOptional()
  @IsIn(['uuid', 'hex', 'base64', 'timestamp'])
  generator?: 'uuid' | 'hex' | 'base64' | 'timestamp';
}

class ExecuteDrillDto {
  @IsOptional()
  @IsString()
  environment?: string;

  @IsOptional()
  @IsBoolean()
  confirmProduction?: boolean;
}

/** Tenant and user always come from the caller's token. */
@ApiTags('ai')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
@Controller('ai')
export class AiController {
  constructor(
    private readonly triageService: TriageService,
    private readonly deflectionService: DeflectionService,
    private readonly clusterService: IncidentClusterService,
    private readonly problemMiningService: ProblemMiningService,
    private readonly routerService: ServiceRequestRouterService,
    private readonly auditArchivalService: AuditArchivalService,
    private readonly policyEngineService: PolicyEngineService,
    private readonly secretsManagerService: SecretsManagerService,
    private readonly drDrillsService: DrDrillsService,
  ) {}

  @Post('triage')
  @Permissions('tickets:write')
  async runTriage(@Body() body: TriageDto, @CurrentUser() user: User) {
    const settings = { ...DEFAULT_TRIAGE, ...(body.settings ?? {}) };
    return this.triageService.triage(user.tenantId, body.ticketId, settings);
  }

  @Get('deflect')
  @Permissions('kb:read')
  async deflect(@Query('q') query: string, @Query('sessionId', ParseUUIDPipe) sessionId: string, @CurrentUser() user: User) {
    return this.deflectionService.suggest({ tenantId: user.tenantId, userId: user.id, roles: user.roles }, sessionId, query ?? '');
  }

  @Post('deflect/feedback')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions('kb:read')
  async feedback(@Body() body: FeedbackDto, @CurrentUser() user: User) {
    await this.deflectionService.recordOutcome(
      { tenantId: user.tenantId, userId: user.id, roles: user.roles },
      body.sessionId,
      body.outcome,
      { articleId: body.articleId, ticketId: body.ticketId },
    );
  }

  @Get('cluster/:ticketId')
  @Permissions('tickets:write')
  async cluster(@Param('ticketId', ParseUUIDPipe) ticketId: string, @CurrentUser() user: User) {
    return this.clusterService.cluster(user.tenantId, ticketId);
  }

  @Post('mine-problems')
  @Permissions('ai:write')
  @HttpCode(HttpStatus.OK)
  async mineProblems(@Body() body: MineProblemsDto, @CurrentUser() user: User) {
    const settings: ProblemMiningSettings = {
      lookbackDays: body.lookbackDays ?? DEFAULT_PROBLEM_MINING.lookbackDays,
      minClusterSize: body.minClusterSize ?? DEFAULT_PROBLEM_MINING.minClusterSize,
      minTextSimilarity: body.minTextSimilarity ?? DEFAULT_PROBLEM_MINING.minTextSimilarity,
      minSharedCis: body.minSharedCis ?? DEFAULT_PROBLEM_MINING.minSharedCis,
    };
    return this.problemMiningService.mineProblems(user.tenantId, settings);
  }

  @Post('service-request/route')
  @Permissions('tickets:create')
  @HttpCode(HttpStatus.OK)
  async routeServiceRequest(@Body() body: RouteServiceRequestDto, @CurrentUser() user: User) {
    return this.routerService.routeRequest(user.tenantId, user.id, {
      text: body.text,
      title: body.title,
      description: body.description,
      channel: body.channel,
    });
  }

  @Get('service-request/catalog')
  @Permissions('tickets:read')
  async listCatalog(@CurrentUser() user: User) {
    return this.routerService.listCatalogItems(user.tenantId);
  }

  @Post('audit/verify-chain')
  @Permissions('admin:audit')
  @HttpCode(HttpStatus.OK)
  async verifyChain(@CurrentUser() user: User) {
    return this.auditArchivalService.verifyChain(user.tenantId);
  }

  @Post('audit/archive')
  @Permissions('admin:audit')
  @HttpCode(HttpStatus.OK)
  async archiveTenant(@Body() body: ArchiveTenantDto, @CurrentUser() user: User) {
    return this.auditArchivalService.archiveTenant(user.tenantId, { batchSize: body.batchSize });
  }

  @Post('audit/verify-archive')
  @Permissions('admin:audit')
  @HttpCode(HttpStatus.OK)
  async verifyArchive(@Body() body: VerifyArchiveDto, @CurrentUser() user: User) {
    return this.auditArchivalService.verifyArchive(user.tenantId, body.manifest);
  }

  @Post('policy/evaluate')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async evaluatePolicy(@Body() body: EvaluatePolicyDto, @CurrentUser() user: User) {
    const input: PolicyInput = {
      tenantId: user.tenantId,
      actor: { id: user.id, roles: user.roles },
      action: body.action,
      resource: body.resource ?? {},
      environment: body.environment ?? {},
      data: body.data ?? {},
    };
    return this.policyEngineService.evaluatePolicy(body.policy, body.language ?? 'json', input, body.policyId, body.policyName);
  }

  @Post('policy/authorize')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async authorize(@Body() body: AuthorizeDto, @CurrentUser() user: User) {
    return this.policyEngineService.authorize(
      user.tenantId,
      { id: user.id, roles: user.roles },
      body.action,
      body.resource ?? {},
      body.data ?? {},
    );
  }

  @Post('policy/rules')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async evaluateRules(@Body() body: EvaluateRulesDto, @CurrentUser() user: User) {
    const input: PolicyInput = {
      tenantId: user.tenantId,
      actor: { id: user.id, roles: user.roles },
      action: body.action,
      resource: body.resource ?? {},
      environment: body.environment ?? {},
      data: body.data ?? {},
    };
    return this.policyEngineService.evaluateRules(user.tenantId, body.triggerEvent, input);
  }

  // ---- Secrets: tenant-scoped and never exposes the bootstrap `env` store ----

  private resolveSecretBackend(backend?: string): SecretBackend | undefined {
    if (!backend) return undefined;
    if (backend === 'env' || !['memory', 'vault', 'kms'].includes(backend)) {
      throw new ForbiddenException(`Secret backend '${backend}' is not available via the API`);
    }
    return backend as SecretBackend;
  }

  private tenantSecretPrefix(user: User): string {
    return `tenants/${user.tenantId}/`;
  }

  private tenantSecretPath(user: User, path: string): string {
    return this.tenantSecretPrefix(user) + path.replace(/^\/+/, '');
  }

  @Get('secrets')
  @Permissions('admin:settings')
  async listSecrets(@Query('prefix') prefix: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    const scopedPrefix = this.tenantSecretPrefix(user) + (prefix ?? '');
    const keys = await this.secretsManagerService.listSecrets(scopedPrefix, this.resolveSecretBackend(backend));
    const base = this.tenantSecretPrefix(user);
    return keys.map((k) => (k.startsWith(base) ? k.slice(base.length) : k));
  }

  @Get('secrets/:path(*)')
  @Permissions('admin:settings')
  async getSecret(@Param('path') path: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    const value = await this.secretsManagerService.getSecret(
      this.tenantSecretPath(user, path),
      this.resolveSecretBackend(backend),
    );
    if (value === null) throw new NotFoundException('Secret not found');
    return { path, value };
  }

  @Post('secrets')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async setSecret(@Body() body: SetSecretDto, @CurrentUser() user: User) {
    await this.secretsManagerService.setSecret(
      this.tenantSecretPath(user, body.path),
      body.value,
      this.resolveSecretBackend(body.backend),
      body.metadata,
    );
    return { ok: true };
  }

  @Delete('secrets/:path(*)')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async deleteSecret(@Param('path') path: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    await this.secretsManagerService.deleteSecret(
      this.tenantSecretPath(user, path),
      this.resolveSecretBackend(backend),
    );
    return { ok: true };
  }

  @Post('secrets/:path(*)/rotate')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async rotateSecret(@Param('path') path: string, @Body() body: RotateSecretDto, @Query('backend') backend: string, @CurrentUser() user: User) {
    const generator = this.buildSecretGenerator(body.generator);
    const meta = await this.secretsManagerService.rotateSecret(
      this.tenantSecretPath(user, path),
      generator,
      this.resolveSecretBackend(backend),
    );
    return meta;
  }

  @Post('secrets/rotation-check')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async runRotationCheck(@Query('backend') backend: string, @CurrentUser() user: User) {
    return this.secretsManagerService.runRotationCheck(
      this.resolveSecretBackend(backend),
      this.tenantSecretPrefix(user),
    );
  }

  /** Map a safe generator name to a function (never eval request input). */
  private buildSecretGenerator(kind?: string): () => string {
    switch (kind) {
      case 'uuid':
        return () => randomUUID();
      case 'hex':
        return () => randomBytes(24).toString('hex');
      case 'base64':
        return () => randomBytes(24).toString('base64');
      case 'timestamp':
      default:
        return () => `rotated-${Date.now()}`;
    }
  }

  @Get('spiffe/identity')
  @Permissions('admin:settings')
  async getSpiffeIdentity(@CurrentUser() user: User) {
    return this.secretsManagerService.getSpiffeIdentity();
  }

  @Get('dr-drills')
  @Permissions('admin:settings')
  async listDrills(@CurrentUser() user: User) {
    return this.drDrillsService.listDrills();
  }

  // Specific `executions` paths must be declared before the `:id` wildcard.
  @Get('dr-drills/executions')
  @Permissions('admin:settings')
  async listExecutions(@CurrentUser() user: User) {
    return this.drDrillsService.listExecutions(user.tenantId);
  }

  @Get('dr-drills/executions/:id')
  @Permissions('admin:settings')
  async getExecution(@Param('id') id: string, @CurrentUser() user: User) {
    const exec = this.drDrillsService.getExecution(id);
    if (!exec) throw new NotFoundException('Execution not found');
    if (exec.tenantId !== user.tenantId) throw new ForbiddenException('Access denied');
    return exec;
  }

  @Post('dr-drills/executions/:id/cancel')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async cancelExecution(@Param('id') id: string, @CurrentUser() user: User) {
    const exec = this.drDrillsService.getExecution(id);
    if (!exec) throw new NotFoundException('Execution not found');
    if (exec.tenantId !== user.tenantId) throw new ForbiddenException('Access denied');
    if (exec.status !== 'running') throw new BadRequestException(`Cannot cancel drill in status ${exec.status}`);
    await this.drDrillsService.cancelDrill(id);
    return { ok: true };
  }

  @Get('dr-drills/:id')
  @Permissions('admin:settings')
  async getDrill(@Param('id') id: string, @CurrentUser() user: User) {
    const drill = this.drDrillsService.getDrill(id);
    if (!drill) throw new NotFoundException('Drill not found');
    return drill;
  }

  @Post('dr-drills/:id/execute')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async executeDrill(
    @Param('id') id: string,
    @Body() body: ExecuteDrillDto,
    @CurrentUser() user: User,
  ) {
    if (!this.drDrillsService.getDrill(id)) throw new NotFoundException('Drill not found');
    try {
      return await this.drDrillsService.executeDrill(
        user.tenantId,
        id,
        user.id,
        body.environment ?? 'staging',
        body.confirmProduction ?? false,
      );
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }
}
