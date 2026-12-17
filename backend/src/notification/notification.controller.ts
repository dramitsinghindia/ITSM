import {
  Controller,
  Post,
  Body,
  Get,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { NotificationService, NotificationPayload } from './notification.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';

@ApiTags('Notifications')
@Controller('api/notifications')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a notification' })
  @Permissions('tickets:write')
  async send(
    @Body() payload: NotificationPayload,
    @CurrentUser() user: any
  ): Promise<{ message: string }> {
    await this.notificationService.sendNotification({
      ...payload,
      tenantId: user.tenantId,
    });
    return { message: 'Notification queued' };
  }

  @Get()
  @ApiOperation({ summary: 'Get notifications for current user' })
  async list(
    @CurrentUser() user: any,
    @Query('limit') limit?: string,
    @Query('unread') unread?: string
  ): Promise<any> {
    const client = await this.notificationService['pool'].connect();
    try {
      let query = `
        SELECT * FROM in_app_notification
        WHERE tenant_id = $1 AND user_id = $2
      `;
      const params: any[] = [user.tenantId, user.id];

      if (unread === 'true') {
        query += ` AND is_read = false`;
      }

      query += ` ORDER BY created_at DESC LIMIT $${params.length + 1}`;
      params.push(parseInt(limit || '50', 10));

      const result = await client.query(query, params);
      return result.rows;
    } finally {
      client.release();
    }
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark notification as read' })
  async markRead(
    @CurrentUser() user: any,
    @Query('id') id: string
  ): Promise<{ message: string }> {
    await this.notificationService['pool'].query(
      `UPDATE in_app_notification SET is_read = true WHERE id = $1 AND tenant_id = $2 AND user_id = $3`,
      [id, user.tenantId, user.id]
    );
    return { message: 'Marked as read' };
  }
}