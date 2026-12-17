import { Controller, Get, Post, Param, Body, Query } from '@nestjs/common';
import { SlaService } from './sla.service';

@Controller('api/sla')
export class SlaController {
  constructor(private readonly slaService: SlaService) {}

  @Get('instances/:ticketId')
  async getInstances(@Param('ticketId') ticketId: string, @Query('tenantId') tenantId: string) {
    return this.slaService.getInstances(tenantId, ticketId);
  }

  @Post('instances/:id/pause')
  async pause(@Param('id') id: string, @Body() body: { reason: 'pending_customer' | 'pending_vendor'; tenantId: string }) {
    return this.slaService.pauseClock(body.tenantId, id, body.reason);
  }

  @Post('instances/:id/resume')
  async resume(@Param('id') id: string, @Body() body: { tenantId: string }) {
    return this.slaService.resumeClock(body.tenantId, id);
  }

  @Get('policies')
  async listPolicies(@Query('tenantId') tenantId: string) {
    return this.slaService.listPolicies(tenantId);
  }
}
