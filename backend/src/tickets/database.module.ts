import { Module, Global, OnModuleDestroy, Inject } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000001';

/** Request context applied to every transaction, so RLS policies and the audit trigger see it. */
export interface DbContext {
  actorId?: string;
  roles?: string[];
}

export interface Database {
  withTenant<T>(tenantId: string, fn: (tx: PoolClient) => Promise<T>, ctx?: DbContext): Promise<T>;
  asSystem<T>(fn: (tx: PoolClient) => Promise<T>): Promise<T>;
}

async function inTransaction<T>(pool: Pool, setup: Array<[string, unknown[]]>, fn: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [sql, params] of setup) await client.query(sql, params);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: 'PG_POOL',
      useFactory: () => {
        const pool = new Pool({
          host: process.env.PG_HOST || 'localhost',
          port: parseInt(process.env.PG_PORT || '5432', 10),
          database: process.env.PG_DATABASE || 'itsm',
          user: process.env.PG_USER || 'itsm_owner',
          password: process.env.PG_PASSWORD || 'itsm_password',
          max: parseInt(process.env.PG_POOL_MAX || '20', 10),
        });
        // An idle client losing its connection must not crash the process.
        pool.on('error', (err) => console.error('PostgreSQL pool error:', err.message));
        return pool;
      },
    },
    {
      provide: 'DATABASE',
      useFactory: (pool: Pool): Database => ({
        withTenant: (tenantId, fn, ctx = {}) =>
          inTransaction(
            pool,
            [
              ["SELECT set_config('app.tenant_id', $1, true)", [tenantId]],
              ["SELECT set_config('app.actor_id', $1, true)", [ctx.actorId || SYSTEM_ACTOR_ID]],
              ["SELECT set_config('app.roles', $1, true)", [(ctx.roles?.length ? ctx.roles : ['tenant_admin']).join(',')]],
            ],
            fn,
          ),
        asSystem: (fn) => inTransaction(pool, [["SELECT set_config('app.roles', 'system', true)", []]], fn),
      }),
      inject: ['PG_POOL'],
    },
  ],
  exports: ['PG_POOL', 'DATABASE'],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject('PG_POOL') private readonly pool: Pool) {}

  async onModuleDestroy() {
    await this.pool.end();
  }
}
