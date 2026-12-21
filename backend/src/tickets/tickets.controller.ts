import { Controller, Get, Post, Param, Body, Query, Res, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Response } from 'express';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { TicketsService, TicketStatus, Actor, VALID_TRANSITIONS, NewTicket } from './tickets.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';
import { LiveUpdatesService } from '../events/live-updates.service';

const STAFF_ROLES = ['tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin', 'agent', 'group_manager'];

const STATUSES = Object.keys(VALID_TRANSITIONS);

class CreateTicketDto {
  @IsIn(['incident', 'request', 'problem', 'change'])
  type!: NewTicket['type'];

  @IsString()
  @Length(3, 300)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  impact?: 1 | 2 | 3;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  urgency?: 1 | 2 | 3;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @IsOptional()
  @IsUuidFormat()
  categoryId?: string;

  /** Staff only: raise on behalf of another user. */
  @IsOptional()
  @IsUuidFormat()
  requesterId?: string;

  /** Staff only. */
  @IsOptional()
  @IsUuidFormat()
  assignmentGroupId?: string;

  /** Staff only. */
  @IsOptional()
  @IsUuidFormat()
  assigneeId?: string;

  @IsOptional()
  @IsIn(['portal', 'email', 'slack', 'teams', 'api', 'monitoring', 'phone'])
  channel?: NewTicket['channel'];
}

class CommentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  body!: string;

  @IsOptional()
  @IsBoolean()
  internal?: boolean;
}

class TransitionDto {
  @IsIn(STATUSES)
  to!: TicketStatus;

  @IsInt()
  @Min(1)
  version!: number;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  note?: string;
}

class AcceptTriageDto {
  @IsInt()
  @Min(1)
  version!: number;
}

const actorOf = (user: User): Actor => ({ id: user.id, tenantId: user.tenantId, roles: user.roles });

@ApiTags('tickets')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('tickets')
export class TicketsController {
  constructor(
    private readonly ticketsService: TicketsService,
    private readonly live: LiveUpdatesService,
  ) {}

  @Get()
  @Permissions('tickets:read')
  async listQueue(@Query('queue') queue: string, @Query('open') open: string, @CurrentUser() user: User) {
    return this.ticketsService.listQueue(actorOf(user), queue || 'my-groups', open !== 'false');
  }

  @Post()
  @Permissions('tickets:create')
  async create(@Body() body: CreateTicketDto, @CurrentUser() user: User) {
    return this.ticketsService.createTicket(actorOf(user), body);
  }

  /** Categories (and, for staff, assignment groups) for the new-ticket form. */
  @Get('options')
  @Permissions('tickets:create')
  async options(@CurrentUser() user: User) {
    return this.ticketsService.formOptions(actorOf(user));
  }

  /**
   * Server-sent events for the workspace. Signals carry ids only (a ticket
   * changed, you have a notification); the browser re-reads through the API, so
   * RLS still decides what it sees. Signals are filtered to the caller's tenant,
   * and end users only get signals about their own tickets and notifications.
   * Registered before ':id' so it is not mistaken for a ticket id.
   */
  @Get('stream')
  @SkipThrottle()
  @Permissions('tickets:read')
  streamTickets(@Query('queue') queue: string, @Res() res: Response, @CurrentUser() user: User) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const staff = user.roles.some((r) => STAFF_ROLES.includes(r));
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('connected', { queue: queue || 'my-groups' });

    const unsubscribe = this.live.listen((signal) => {
      if (signal.tenantId !== user.tenantId) return;
      if (signal.kind === 'notification') {
        if (signal.userIds?.includes(user.id)) send('notification', { type: signal.type, ticketId: signal.ticketId });
        return;
      }
      if (!staff && signal.requesterId !== user.id) return;
      send('ticket', { type: signal.type, ticketId: signal.ticketId });
    });
    const keepalive = setInterval(() => res.write(`:keepalive\n\n`), 15000);
    res.on('close', () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  }

  /** Recent Change lookup for ITOM correlation RCA weighting. */
  @Get('changes/recent')
  @Permissions('tickets:read')
  async recentChanges(@Query('ci_id') ciId: string, @Query('since') since: string, @CurrentUser() user: User) {
    return this.ticketsService.recentChangeCheck(actorOf(user), ciId, since);
  }

  @Get(':id')
  @Permissions('tickets:read')
  async getTicket(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.ticketsService.getTicket(actorOf(user), id);
  }

  /** Pre-CAB collision check joining ITSM freeze/change windows with ITOM service blast radius. */
  @Get(':id/change-collisions')
  @Permissions('tickets:read')
  async getChangeCollisions(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.ticketsService.checkChangeCollisions(actorOf(user), id);
  }

  @Get(':id/activity')
  @Permissions('tickets:read')
  async getActivity(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.ticketsService.getActivity(actorOf(user), id);
  }

  @Post(':id/comments')
  @Permissions('tickets:read')
  async addComment(@Param('id', ParseUUIDPipe) id: string, @Body() body: CommentDto, @CurrentUser() user: User) {
    return this.ticketsService.addComment(actorOf(user), id, body.body, body.internal ?? false);
  }

  @Post(':id/transition')
  @Permissions('tickets:transition')
  async transition(@Param('id', ParseUUIDPipe) id: string, @Body() body: TransitionDto, @CurrentUser() user: User) {
    return this.ticketsService.transition(actorOf(user), id, body.to, body.version, body.note);
  }

  @Post(':id/triage/accept')
  @Permissions('tickets:write')
  async acceptTriage(@Param('id', ParseUUIDPipe) id: string, @Body() body: AcceptTriageDto, @CurrentUser() user: User) {
    return this.ticketsService.acceptTriage(actorOf(user), id, body.version);
  }
}
