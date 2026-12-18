import { Controller, Get, Post, Body, Query, Param, UseGuards, ParseUUIDPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsObject, IsOptional } from 'class-validator';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { TriageService, TriageSettings, DEFAULT_TRIAGE, IncidentClusterService } from './triage.service';
import { DeflectionService } from './deflection.service';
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
}
