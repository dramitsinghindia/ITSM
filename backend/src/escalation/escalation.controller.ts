import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, MaxLength, Min, ValidateIf } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { User } from '../auth/auth.service';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { EscalationAdminService } from './escalation-admin.service';
import { EscalationService } from './escalation.service';
import type { Step } from './policy';

class EscalateDto {
  @IsIn(['expert', 'management'])
  path!: 'expert' | 'management';

  @IsString()
  @Length(5, 1000)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  transfer?: boolean;
}

class AcknowledgeDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

class TemplateDto {
  @IsString()
  template!: string;
}

class PolicyDto {
  @IsInt()
  @Min(1)
  version!: number;

  @IsString()
  name!: string;

  @IsObject()
  match!: Record<string, unknown>;

  @IsBoolean()
  businessHours!: boolean;

  @IsBoolean()
  requireNote!: boolean;

  @IsArray()
  steps!: Step[];

  @IsArray()
  @IsString({ each: true })
  fallback!: string[];
}

class LinkDto {
  /** null removes the link. */
  @ValidateIf((o: LinkDto) => o.id !== null)
  @IsUuidFormat()
  id!: string | null;
}

/** Escalation of one ticket. Staff only: history can name people and internal reasons. */
@ApiTags('tickets')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions('tickets:write')
@Controller('tickets/:id/escalation')
export class EscalationController {
  constructor(private readonly escalation: EscalationService) {}

  @Get()
  @ApiOperation({ summary: 'Current escalation and its history' })
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.escalation.get(user, id);
  }

  @Post()
  @ApiOperation({ summary: 'Escalate by hand, for expert help or to management' })
  escalate(@Param('id', ParseUUIDPipe) id: string, @Body() body: EscalateDto, @CurrentUser() user: User) {
    return this.escalation.escalate(user, id, body);
  }

  @Post('acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Say "I have this": stops further alerts until the situation gets worse' })
  acknowledge(@Param('id', ParseUUIDPipe) id: string, @Body() body: AcknowledgeDto, @CurrentUser() user: User) {
    return this.escalation.acknowledge(user, id, body.note);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions('admin:settings')
@Controller('admin/escalation')
export class EscalationAdminController {
  constructor(private readonly admin: EscalationAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Policies, group chain, managers, templates and warnings' })
  settings(@CurrentUser() user: User) {
    return this.admin.settings(user);
  }

  @Post('template')
  @HttpCode(200)
  @ApiOperation({ summary: 'Replace all policies with a template' })
  template(@Body() body: TemplateDto, @CurrentUser() user: User) {
    return this.admin.applyTemplate(user, body.template);
  }

  @Put('policies/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: PolicyDto, @CurrentUser() user: User) {
    const { version, ...policy } = body;
    return this.admin.updatePolicy(user, id, version, policy);
  }

  @Put('groups/:id/next')
  nextGroup(@Param('id', ParseUUIDPipe) id: string, @Body() body: LinkDto, @CurrentUser() user: User) {
    return this.admin.setNextGroup(user, id, body.id);
  }

  @Put('users/:id/manager')
  manager(@Param('id', ParseUUIDPipe) id: string, @Body() body: LinkDto, @CurrentUser() user: User) {
    return this.admin.setManager(user, id, body.id);
  }
}
