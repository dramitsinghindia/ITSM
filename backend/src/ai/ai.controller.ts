import { Controller, Get, Post, Body, Query, Param } from '@nestjs/common';
import { TriageService, TriageSettings, DEFAULT_TRIAGE } from './triage.service';
import { DeflectionService } from './deflection.service';
import { IncidentClusterService } from './triage.service';

@Controller('api/ai')
export class AiController {
  constructor(
    private readonly triageService: TriageService,
    private readonly deflectionService: DeflectionService,
    private readonly clusterService: IncidentClusterService
  ) {}

  @Post('triage')
  async runTriage(@Body() body: { ticketId: string; tenantId: string; settings?: Partial<TriageSettings> }) {
    const settings = body.settings ? { ...DEFAULT_TRIAGE, ...body.settings } : DEFAULT_TRIAGE;
    return this.triageService.triage(body.tenantId, body.ticketId, settings);
  }

  @Get('deflect')
  async deflect(@Query('q') query: string, @Query('tenantId') tenantId: string, @Query('userId') userId: string, @Query('sessionId') sessionId: string) {
    return this.deflectionService.suggest({ tenantId, userId, roles: [] }, sessionId, query);
  }

  @Post('deflect/feedback')
  async feedback(@Body() body: { eventId: string; outcome: 'viewed' | 'solved' | 'ticket_created'; sessionId: string; userId: string; tenantId: string }) {
    return this.deflectionService.recordOutcome(
      { tenantId: body.tenantId, userId: body.userId, roles: [] },
      body.sessionId,
      body.outcome
    );
  }

  @Get('cluster/:ticketId')
  async cluster(@Param('ticketId') ticketId: string, @Query('tenantId') tenantId: string) {
    return this.clusterService.cluster(tenantId, ticketId);
  }
}
