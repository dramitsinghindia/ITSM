import { Module, Global } from '@nestjs/common';
import { Pool } from 'pg';

@Global()
@Module({
  providers: [
    {
      provide: 'PG_POOL',
      useFactory: () => {
        return new Pool({
          host: process.env.PG_HOST || 'localhost',
          port: parseInt(process.env.PG_PORT || '5432', 10),
          database: process.env.PG_DATABASE || 'itsm',
          user: process.env.PG_USER || 'itsm_owner',
          password: process.env.PG_PASSWORD || 'itsm_password',
          max: 20,
        });
      },
    },
    {
      provide: 'DATABASE',
      useFactory: (pool: Pool) => ({
        withTenant: async <T>(tenantId: string, fn: (tx: any) => Promise<T>, actorId?: string, roles?: string) => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
            await client.query("SELECT set_config('app.actor_id', $1, true)", [actorId || '00000000-0000-0000-0000-000000000001']);
            await client.query("SELECT set_config('app.roles', $1, true)", [roles || 'tenant_admin']);
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
          } catch (e) {
            await client.query('ROLLBACK');
            throw e;
          } finally {
            client.release();
          }
        },
        asSystem: async <T>(fn: (tx: any) => Promise<T>) => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query("SELECT set_config('app.roles', $1, true)", ['system']);
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
          } catch (e) {
            await client.query('ROLLBACK');
            throw e;
          } finally {
            client.release();
          }
        },
      }),
      inject: ['PG_POOL'],
    },
  ],
  exports: ['PG_POOL', 'DATABASE'],
})
export class DatabaseModule {}
