import { Controller, Get, Post, Body, Query, Param } from '@nestjs/common';
import { TriageService } from './triage.service';
import { DeflectionService } from './deflection.service';

@Controller('api/ai')
export class AiController {
  constructor(
    private readonly triageService: TriageService,
    private readonly deflectionService: DeflectionService
  ) {}

  @Post('triage')
  async runTriage(@Body() body: { ticketId: string; tenantId: string }) {
    return this.triageService.triageTicket(body.ticketId, body.tenantId);
  }

  @Get('deflect')
  async deflect(@Query('q') query: string, @Query('tenantId') tenantId: string, @Query('userId') userId: string) {
    return this.deflectionService.suggest(query, tenantId, userId);
  }

  @Post('deflect/feedback')
  async feedback(@Body() body: { eventId: string; outcome: 'viewed' | 'solved' | 'ticket_created' }) {
    return this.deflectionService.recordFeedback(body.eventId, body.outcome);
  }

  @Get('cluster/:ticketId')
  async cluster(@Param('ticketId') ticketId: string) {
    return this.triageService.findCluster(ticketId);
  }
}
