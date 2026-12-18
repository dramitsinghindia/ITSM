import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { LoggerService } from '../../common/logging/logger.service';

type Permission = 
  | 'tickets:read' | 'tickets:create' | 'tickets:write' | 'tickets:delete'
  | 'tickets:transition' | 'tickets:assign'
  | 'sla:read' | 'sla:write'
  | 'ai:read' | 'ai:write'
  | 'kb:read' | 'kb:write' | 'kb:publish'
  | 'cmdb:read' | 'cmdb:write'
  | 'admin:users' | 'admin:settings' | 'admin:audit'
  | 'reports:read' | 'reports:write';

const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  tenant_admin: [
    'tickets:read', 'tickets:create', 'tickets:write', 'tickets:delete', 'tickets:transition', 'tickets:assign',
    'sla:read', 'sla:write',
    'ai:read', 'ai:write',
    'kb:read', 'kb:write', 'kb:publish',
    'cmdb:read', 'cmdb:write',
    'admin:users', 'admin:settings', 'admin:audit',
    'reports:read', 'reports:write',
  ],
  group_manager: [
    'tickets:read', 'tickets:create', 'tickets:write', 'tickets:transition', 'tickets:assign',
    'sla:read',
    'kb:read', 'kb:write',
    'cmdb:read',
    'reports:read',
  ],
  agent: [
    'tickets:read', 'tickets:create', 'tickets:write', 'tickets:transition',
    'sla:read',
    'kb:read',
    'cmdb:read',
  ],
  end_user: [
    'tickets:read', // own tickets only (enforced by RLS)
    'tickets:create', // raise tickets for themselves
    'kb:read', // public/internal only (enforced by RLS)
  ],
};

// Roles defined by the database enum (user_role). The older names above are kept as aliases.
ROLE_PERMISSIONS.tier1_agent = ROLE_PERMISSIONS.agent;
ROLE_PERMISSIONS.tier2_specialist = [...ROLE_PERMISSIONS.agent, 'tickets:assign', 'ai:read'];
ROLE_PERMISSIONS.change_manager = [...ROLE_PERMISSIONS.group_manager, 'sla:write', 'admin:audit'];

@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger: LoggerService;

  constructor(private readonly reflector: Reflector) {
    this.logger = new LoggerService(PermissionsGuard.name);
  }

  canActivate(context: ExecutionContext): boolean {
    const requiredPermissions = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();
    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    const userPermissions = this.getUserPermissions(user.roles || []);
    const hasPermission = requiredPermissions.every((p) => userPermissions.includes(p));

    if (!hasPermission) {
      this.logger.warn('Access denied: insufficient permissions', {
        userId: user.id,
        requiredPermissions,
        userPermissions,
      });
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }

  private getUserPermissions(roles: string[]): Permission[] {
    const permissions = new Set<Permission>();
    for (const role of roles) {
      const rolePerms = ROLE_PERMISSIONS[role] || [];
      for (const p of rolePerms) {
        permissions.add(p);
      }
    }
    return Array.from(permissions);
  }
}