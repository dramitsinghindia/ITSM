import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { LoggerService } from '../logging/logger.service';

@Injectable()
export class TenantGuard implements CanActivate {
  private readonly logger: LoggerService;

  constructor() {
    this.logger = new LoggerService(TenantGuard.name);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const tenantId = request.headers['x-tenant-id'] as string;

    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    // If x-tenant-id header is provided, verify user belongs to that tenant
    if (tenantId && tenantId !== user.tenantId) {
      this.logger.warn('Tenant access denied', {
        userId: user.id,
        userTenant: user.tenantId,
        requestedTenant: tenantId,
      });
      throw new ForbiddenException('Access denied to this tenant');
    }

    return true;
  }
}