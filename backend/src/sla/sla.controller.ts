import { Controller, Get, Post, Param, Body, UseGuards, ParseUUIDPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { SlaService } from './sla.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';

class PauseDto {
  @IsIn(['pending_customer', 'pending_vendor'])
  reason!: 'pending_customer' | 'pending_vendor';
}

/** The tenant always comes from the caller's token, never from the request. */
@ApiTags('sla')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('sla')
export class SlaController {
  constructor(private readonly slaService: SlaService) {}

  @Get('instances/:ticketId')
  @Permissions('sla:read')
  async getInstances(@Param('ticketId', ParseUUIDPipe) ticketId: string, @CurrentUser() user: User) {
    return this.slaService.getInstances(user.tenantId, ticketId);
  }

  @Post('instances/:id/pause')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions('sla:write')
  async pause(@Param('id', ParseUUIDPipe) id: string, @Body() body: PauseDto, @CurrentUser() user: User) {
    await this.slaService.pauseClock(user.tenantId, id, body.reason);
  }

  @Post('instances/:id/resume')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions('sla:write')
  async resume(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    await this.slaService.resumeClock(user.tenantId, id);
  }

  @Get('policies')
  @Permissions('sla:read')
  async listPolicies(@CurrentUser() user: User) {
    return this.slaService.listPolicies(user.tenantId);
  }
}
