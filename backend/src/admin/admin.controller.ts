import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';
import { AdminService } from './admin.service';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('users')
  @Permissions('admin:users')
  @ApiOperation({ summary: 'List users in the caller tenant with roles and groups' })
  listUsers(
    @Query('q') q: string,
    @Query('role') role: string,
    @Query('active') active: string,
    @Query('limit') limit: string,
    @CurrentUser() user: User,
  ) {
    return this.adminService.listUsers(user.tenantId, { q, role, active, limit }, user);
  }

  @Get('audit')
  @Permissions('admin:audit')
  @ApiOperation({ summary: 'Read recent hash-chained audit entries for the caller tenant' })
  listAudit(
    @Query('limit') limit: string,
    @Query('offset') offset: string,
    @Query('action') action: string,
    @Query('entityType') entityType: string,
    @Query('actorId') actorId: string,
    @Query('q') q: string,
    @CurrentUser() user: User,
  ) {
    return this.adminService.listAudit(
      user.tenantId,
      { limit, offset, action, entityType, actorId, q },
      user,
    );
  }
}
