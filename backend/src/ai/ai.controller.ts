import { Controller, Get, Post, Body, Query, Param, UseGuards, ParseUUIDPipe, HttpCode, HttpStatus, Delete, NotFoundException, ForbiddenException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsObject, IsOptional } from 'class-validator';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { TriageService, TriageSettings, DEFAULT_TRIAGE, IncidentClusterService } from './triage.service';
import { DeflectionService } from './deflection.service';
import { ProblemMiningService, DEFAULT_PROBLEM_MINING, ProblemMiningSettings } from './problem-mining.service';
import { ServiceRequestRouterService } from './service-request-router.service';
import { AuditArchivalService } from './audit-archival.service';
import { PolicyEngineService, PolicyInput } from './policy-engine.service';
import { SecretsManagerService } from './secrets-manager.service';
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

  @Get('secrets')
  @Permissions('admin:settings')
  async listSecrets(@Query('prefix') prefix: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    return this.secretsManagerService.listSecrets(prefix ?? '', (backend as any) ?? undefined);
  }

  @Get('secrets/:path(*)')
  @Permissions('admin:settings')
  async getSecret(@Param('path') path: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    const value = await this.secretsManagerService.getSecret(path, (backend as any) ?? undefined);
    if (value === null) throw new NotFoundException('Secret not found');
    return { path, value };
  }

  @Post('secrets')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async setSecret(@Body() body: SetSecretDto, @CurrentUser() user: User) {
    await this.secretsManagerService.setSecret(body.path, body.value, (body.backend as any) ?? undefined, body.metadata);
    return { ok: true };
  }

  @Delete('secrets/:path(*)')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async deleteSecret(@Param('path') path: string, @Query('backend') backend: string, @CurrentUser() user: User) {
    await this.secretsManagerService.deleteSecret(path, (backend as any) ?? undefined);
    return { ok: true };
  }

  @Post('secrets/:path(*)/rotate')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async rotateSecret(@Param('path') path: string, @Body() body: RotateSecretDto, @Query('backend') backend: string, @CurrentUser() user: User) {
    const generator = body.generator ? new Function('return ' + body.generator)() : () => `rotated-${Date.now()}`;
    const meta = await this.secretsManagerService.rotateSecret(path, generator, (backend as any) ?? undefined);
    return meta;
  }

  @Post('secrets/rotation-check')
  @Permissions('admin:settings')
  @HttpCode(HttpStatus.OK)
  async runRotationCheck(@Query('backend') backend: string, @CurrentUser() user: User) {
    return this.secretsManagerService.runRotationCheck((backend as any) ?? undefined);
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
    return this.drDrillsService.executeDrill(
      user.tenantId,
      id,
      user.id,
      body.environment ?? 'staging',
      body.confirmProduction ?? false,
    );
  }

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
    await this.drDrillsService.cancelDrill(id);
    return { ok: true };
  }
}

class MineProblemsDto {
  @IsOptional()
  lookbackDays?: number;

  @IsOptional()
  minClusterSize?: number;

  @IsOptional()
  minTextSimilarity?: number;

  @IsOptional()
  minSharedCis?: number;
}

class RouteServiceRequestDto {
  text!: string;

  @IsOptional()
  title?: string;

  @IsOptional()
  description?: string;

  @IsOptional()
  channel?: string;
}

class ArchiveTenantDto {
  @IsOptional()
  batchSize?: number;
}

class VerifyArchiveDto {
  manifest!: any;
}

class EvaluatePolicyDto {
  policy!: string | object;
  language?: 'rego' | 'cedar' | 'json';
  action!: string;
  resource?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  data?: Record<string, unknown>;
  policyId?: string;
  policyName?: string;
}

class AuthorizeDto {
  action!: string;
  resource?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

class EvaluateRulesDto {
  triggerEvent!: string;
  action!: string;
  resource?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

class SetSecretDto {
  path!: string;
  value!: string;
  backend?: string;
  metadata?: Record<string, unknown>;
}

class RotateSecretDto {
  generator?: string; // JavaScript function body as string, e.g., "() => crypto.randomUUID()"
}

class ExecuteDrillDto {
  environment?: string;
  confirmProduction?: boolean;
}
