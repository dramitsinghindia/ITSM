import { Controller, Get, HttpCode, HttpStatus, Inject, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';
import { Database } from '../tickets/database.module';
import { WAITING_PREFIX } from './types';

/** Operator view of the caller's tenant's event outbox (RLS scopes it to the tenant). */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('tenant_admin')
@Controller('admin/outbox')
export class OutboxAdminController {
  constructor(@Inject('DATABASE') private readonly db: Database) {}

  @Get('stats')
  @ApiOperation({ summary: 'Counts of pending (of which waiting for an offline system), parked and published events' })
  stats(@CurrentUser() user: User) {
    return this.db.withTenant(user.tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT count(*) FILTER (WHERE published_at IS NULL AND dead_at IS NULL)::int AS pending,
                count(*) FILTER (WHERE published_at IS NULL AND dead_at IS NULL AND last_error LIKE '${WAITING_PREFIX}%')::int AS waiting,
                count(*) FILTER (WHERE dead_at IS NOT NULL)::int AS dead,
                count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published,
                min(created_at) FILTER (WHERE published_at IS NULL AND dead_at IS NULL) AS oldest_pending
           FROM outbox_event WHERE tenant_id = current_setting('app.tenant_id')::uuid`,
      );
      return rows[0];
    });
  }

  @Get('dead')
  @ApiOperation({ summary: 'Events parked after exhausting retries' })
  dead(@CurrentUser() user: User) {
    return this.db.withTenant(user.tenantId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, event_type, entity_type, entity_id, attempts, last_error, created_at, dead_at
           FROM outbox_event
          WHERE tenant_id = current_setting('app.tenant_id')::uuid AND dead_at IS NOT NULL
          ORDER BY dead_at DESC LIMIT 200`,
      );
      return rows;
    });
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Re-queue a parked event' })
  async retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    const updated = await this.db.withTenant(user.tenantId, (tx) =>
      tx.query(
        `UPDATE outbox_event SET dead_at = NULL, attempts = 0, next_attempt_at = now()
          WHERE id = $1 AND tenant_id = current_setting('app.tenant_id')::uuid AND dead_at IS NOT NULL`,
        [id],
      ),
    );
    if (updated.rowCount === 0) throw new NotFoundException('No parked event with that id');
  }
}
