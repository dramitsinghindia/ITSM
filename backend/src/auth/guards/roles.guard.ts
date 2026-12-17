import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger: LoggerService;

  constructor(private readonly reflector: Reflector) {
    this.logger = new LoggerService(RolesGuard.name);
  }

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();
    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    const hasRole = requiredRoles.some((role) => user.roles?.includes(role));
    
    if (!hasRole) {
      this.logger.warn('Access denied: insufficient roles', {
        userId: user.id,
        requiredRoles,
        userRoles: user.roles,
      });
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}