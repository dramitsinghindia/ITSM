import { Injectable, Inject, BadRequestException } from '@nestjs/common';
import { Database } from '../tickets/database.module';
import { UUID_FORMAT } from '../common/validation/is-uuid-format';
import type { User } from '../auth/auth.service';

const ROLES = new Set(['end_user', 'tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin']);
const ACTIONS = new Set(['INSERT', 'UPDATE', 'DELETE']);

export interface ListUsersOptions {
  q?: string;
  role?: string;
  active?: string;
  limit?: string;
}

export interface ListAuditOptions {
  limit?: string;
  offset?: string;
  action?: string;
  entityType?: string;
  actorId?: string;
  q?: string;
}

export interface AdminUserRow {
  id: string;
  email: string;
  displayName: string;
  roles: string[];
  groups: string[];
  active: boolean;
  department: string | null;
  timezone: string;
  attributes: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AuditRow {
  seq: string;
  actorId: string | null;
  actorName: string;
  entityType: string;
  entityId: string;
  action: string;
  changedFields: string[] | null;
  requestId: string | null;
  occurredAt: string;
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

@Injectable()
export class AdminService {
  constructor(@Inject('DATABASE') private readonly db: Database) {}

  async listUsers(tenantId: string, opts: ListUsersOptions, user: User): Promise<AdminUserRow[]> {
    const q = opts.q?.trim() || null;
    const role = opts.role?.trim() || null;
    if (role && !ROLES.has(role)) throw new BadRequestException(`Unknown role '${role}'`);

    let active: boolean | null = null;
    if (opts.active === 'true') active = true;
    else if (opts.active === 'false') active = false;
    else if (opts.active && opts.active !== 'all') throw new BadRequestException("active must be 'true' or 'false'");

    const limit = clampInt(opts.limit, 100, 1, 500);

    return this.db.withTenant(
      tenantId,
      async (tx) => {
        const { rows } = await tx.query(
          `SELECT u.id,
                  u.email,
                  u.display_name AS "displayName",
                  u.roles::text[] AS roles,
                  u.active,
                  u.department,
                  u.timezone,
                  u.attributes,
                  u.created_at AS "createdAt",
                  u.updated_at AS "updatedAt",
                  COALESCE(array_agg(g.name ORDER BY g.name) FILTER (WHERE g.id IS NOT NULL), '{}') AS groups
             FROM app_user u
             LEFT JOIN group_member gm ON gm.tenant_id = u.tenant_id AND gm.user_id = u.id
             LEFT JOIN assignment_group g ON g.tenant_id = gm.tenant_id AND g.id = gm.group_id
            WHERE u.tenant_id = current_setting('app.tenant_id')::uuid
              AND ($1::text IS NULL OR u.email ILIKE '%' || $1 || '%' OR u.display_name ILIKE '%' || $1 || '%')
              AND ($2::text IS NULL OR $2 = ANY(u.roles::text[]))
              AND ($3::boolean IS NULL OR u.active = $3)
            GROUP BY u.tenant_id, u.id
            ORDER BY u.display_name, u.email
            LIMIT $4::int`,
          [q, role, active, limit],
        );
        return rows as AdminUserRow[];
      },
      { actorId: user.id, roles: user.roles },
    );
  }

  async listAudit(
    tenantId: string,
    opts: ListAuditOptions,
    user: User,
  ): Promise<{ items: AuditRow[]; total: number; limit: number; offset: number }> {
    const limit = clampInt(opts.limit, 50, 1, 200);
    const offset = clampInt(opts.offset, 0, 0, 100000);
    const action = opts.action?.trim().toUpperCase() || null;
    if (action && !ACTIONS.has(action)) throw new BadRequestException('action must be INSERT, UPDATE or DELETE');

    const entityType = opts.entityType?.trim() || null;
    const q = opts.q?.trim() || null;

    const actorId: string | null = opts.actorId?.trim() || null;
    if (actorId && !UUID_FORMAT.test(actorId)) throw new BadRequestException('actorId must be a UUID');

    const result = await this.db.withTenant(
      tenantId,
      async (tx) => {
        const { rows } = await tx.query(
          `SELECT l.seq::text AS seq,
                  l.actor_id AS "actorId",
                  COALESCE(u.display_name, 'System') AS "actorName",
                  l.entity_type AS "entityType",
                  l.entity_id AS "entityId",
                  l.action,
                  l.changed_fields AS "changedFields",
                  l.request_id AS "requestId",
                  l.occurred_at AS "occurredAt",
                  count(*) OVER()::int AS "total"
             FROM audit_log l
             LEFT JOIN app_user u ON u.tenant_id = l.tenant_id AND u.id = l.actor_id
            WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
              AND ($1::text IS NULL OR l.action = $1)
              AND ($2::text IS NULL OR l.entity_type = $2)
              AND ($3::uuid IS NULL OR l.actor_id = $3::uuid)
              AND ($4::text IS NULL OR l.entity_type ILIKE '%' || $4 || '%'
                   OR l.action ILIKE '%' || $4 || '%'
                   OR l.entity_id::text ILIKE '%' || $4 || '%'
                   OR l.request_id ILIKE '%' || $4 || '%'
                   OR u.display_name ILIKE '%' || $4 || '%')
            ORDER BY l.occurred_at DESC, l.seq DESC
            LIMIT $5::int OFFSET $6::int`,
          [action, entityType, actorId, q, limit, offset],
        );
        const total = rows[0]?.total ?? 0;
        const items = rows.map((row) => {
          const item = { ...row };
          delete item.total;
          return item as AuditRow;
        });
        return { items, total, limit, offset };
      },
      { actorId: user.id, roles: user.roles },
    );

    return result;
  }
}
