import {
  Controller,
  Post,
  Body,
  Get,
  Query,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsUuidFormat } from '../common/validation/is-uuid-format';
import { NotificationService, NotificationChannel } from './notification.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { User } from '../auth/auth.service';

class SendNotificationDto {
  @IsOptional()
  @IsUuidFormat()
  userId?: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsIn(['email', 'slack', 'teams', 'webhook', 'in_app'], { each: true })
  channels!: NotificationChannel[];

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  body!: string;

  @IsOptional()
  @IsUuidFormat()
  ticketId?: string;

  @IsIn(['low', 'medium', 'high', 'urgent'])
  priority!: 'low' | 'medium' | 'high' | 'urgent';
}

@ApiTags('Notifications')
@Controller('notifications')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a notification' })
  @Permissions('tickets:write')
  async send(@Body() payload: SendNotificationDto, @CurrentUser() user: User): Promise<{ message: string }> {
    await this.notificationService.sendNotification({ ...payload, tenantId: user.tenantId });
    return { message: 'Notification queued' };
  }

  @Get()
  @ApiOperation({ summary: 'Get notifications for current user' })
  async list(@CurrentUser() user: User, @Query('limit') limit?: string, @Query('unread') unread?: string) {
    const n = Math.min(Math.max(parseInt(limit || '50', 10) || 50, 1), 200);
    return this.notificationService.listForUser(user.tenantId, user.id, n, unread === 'true');
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark notification as read' })
  async markRead(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<{ message: string }> {
    await this.notificationService.markRead(user.tenantId, user.id, id);
    return { message: 'Marked as read' };
  }
}
