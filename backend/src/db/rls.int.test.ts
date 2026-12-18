/**
 * Integration tests: tenant isolation is enforced by PostgreSQL itself.
 *
 * Connects as the application role (itsm_app) and checks that row-level
 * security, not application code, keeps tenants and roles apart. Needs a
 * migrated, seeded database:
 *
 *   PG_HOST=... APP_DB_PASSWORD=... PG_MIGRATION_PASSWORD=... npm run test:int
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';

const TENANT_A = '00000000-0000-0000-0000-000000000001';
const TENANT_B = '0000000b-0000-0000-0000-00000000000b';
const USER_B = '0000000b-0000-0000-0000-0000000000b1';
const TICKET_B = '0000000b-0000-0000-0000-0000000000c1';
const ADMIN_A = '11111111-1111-1111-1111-111111111111';
const END_USER_A = '55555555-5555-5555-5555-555555555555';

const connect = async (user: string, password: string) => {
  const c = new Client({
    host: process.env.PG_HOST || 'localhost',
    port: parseInt(process.env.PG_PORT || '5432', 10),
    database: process.env.PG_DATABASE || 'itsm',
    user,
    password,
  });
  await c.connect();
  return c;
};

let owner: Client;
let app: Client;

/** Runs fn in a transaction with the request context the API would set. */
async function as<T>(ctx: { tenant?: string; actor?: string; roles?: string }, fn: (c: Client) => Promise<T>): Promise<T> {
  await app.query('BEGIN');
  try {
    if (ctx.tenant) await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [ctx.tenant]);
    if (ctx.actor) await app.query(`SELECT set_config('app.actor_id', $1, true)`, [ctx.actor]);
    if (ctx.roles) await app.query(`SELECT set_config('app.roles', $1, true)`, [ctx.roles]);
    return await fn(app);
  } finally {
    await app.query('ROLLBACK');
  }
}

const count = async (c: Client, sql: string, params: unknown[] = []) => Number((await c.query(sql, params)).rows[0].n);

describe('row-level security as itsm_app', () => {
  before(async () => {
    owner = await connect(process.env.PG_MIGRATION_USER || 'itsm_owner', process.env.PG_MIGRATION_PASSWORD || 'itsm_password');
    app = await connect(process.env.APP_DB_USER || 'itsm_app', process.env.APP_DB_PASSWORD || 'itsm_app_password');
    // A second tenant with one ticket, created by the owner role.
    await owner.query(`INSERT INTO tenant (id, slug, name) VALUES ($1, 'rls-test-b', 'RLS Test B') ON CONFLICT DO NOTHING`, [TENANT_B]);
    await owner.query(
      `INSERT INTO app_user (id, tenant_id, email, display_name, roles) VALUES ($1, $2, 'b@example.test', 'B User', '{tenant_admin}')
       ON CONFLICT DO NOTHING`,
      [USER_B, TENANT_B],
    );
    await owner.query(
      `INSERT INTO ticket (id, tenant_id, type, status, title, requester_id) VALUES ($1, $2, 'incident', 'new', 'Tenant B secret', $3)
       ON CONFLICT DO NOTHING`,
      [TICKET_B, TENANT_B, USER_B],
    );
  });

  after(async () => {
    await owner.query(`DELETE FROM ticket WHERE tenant_id = $1`, [TENANT_B]);
    await owner.query(`DELETE FROM ticket_counter WHERE tenant_id = $1`, [TENANT_B]);
    await owner.query(`DELETE FROM app_user WHERE tenant_id = $1`, [TENANT_B]);
    await owner.query(`DELETE FROM tenant WHERE id = $1`, [TENANT_B]);
    await app.end();
    await owner.end();
  });

  test('the application role cannot bypass RLS', async () => {
    const { rows } = await app.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
    assert.deepEqual(rows[0], { rolsuper: false, rolbypassrls: false });
  });

  test('without a tenant context nothing is visible (fail closed)', async () => {
    await as({}, async (c) => {
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket'), 0);
      assert.equal(await count(c, 'SELECT count(*) n FROM app_user'), 0);
    });
  });

  test('a tenant sees its own tickets and never another tenant\'s', async () => {
    await as({ tenant: TENANT_A, actor: ADMIN_A, roles: 'tenant_admin' }, async (c) => {
      assert.ok((await count(c, 'SELECT count(*) n FROM ticket')) > 0);
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket WHERE id = $1', [TICKET_B]), 0);
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket WHERE tenant_id <> $1', [TENANT_A]), 0);
    });
    await as({ tenant: TENANT_B, actor: USER_B, roles: 'tenant_admin' }, async (c) => {
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket'), 1);
    });
  });

  test('writes into another tenant are rejected by WITH CHECK', async () => {
    await as({ tenant: TENANT_A, actor: ADMIN_A, roles: 'tenant_admin' }, async (c) => {
      await assert.rejects(
        c.query(`INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body) VALUES ($1, $2, $3, 'x')`, [TENANT_B, TICKET_B, ADMIN_A]),
        /row-level security/,
      );
    });
  });

  test('updates cannot reach another tenant\'s rows', async () => {
    await as({ tenant: TENANT_A, actor: ADMIN_A, roles: 'tenant_admin' }, async (c) => {
      const res = await c.query(`UPDATE ticket SET title = 'hijacked' WHERE id = $1`, [TICKET_B]);
      assert.equal(res.rowCount, 0);
    });
  });

  test('end users see only their own tickets and no internal work notes', async () => {
    await as({ tenant: TENANT_A, actor: END_USER_A, roles: 'end_user' }, async (c) => {
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket WHERE requester_id <> $1', [END_USER_A]), 0);
      assert.equal(await count(c, 'SELECT count(*) n FROM ticket_comment WHERE is_internal'), 0);
    });
  });

  test('the application role cannot provision tenants or write the audit log', async () => {
    await as({ tenant: TENANT_A, actor: ADMIN_A, roles: 'tenant_admin' }, async (c) => {
      await assert.rejects(c.query(`INSERT INTO tenant (slug, name) VALUES ('evil-tenant', 'x')`), /permission denied|row-level security/);
    });
    await as({ tenant: TENANT_A }, async (c) => {
      await assert.rejects(
        c.query(`INSERT INTO audit_log (tenant_id, entity_type, entity_id, action, row_hash) VALUES ($1, 'x', $1, 'INSERT', '\\x00')`, [TENANT_A]),
        /permission denied/,
      );
    });
  });

  test('audited writes still succeed through the SECURITY DEFINER trigger', async () => {
    await as({ tenant: TENANT_A, actor: ADMIN_A, roles: 'tenant_admin' }, async (c) => {
      const before = await count(c, `SELECT count(*) n FROM audit_log WHERE entity_type = 'ticket_comment'`);
      const [ticket] = (await c.query('SELECT id FROM ticket LIMIT 1')).rows;
      await c.query(`INSERT INTO ticket_comment (tenant_id, ticket_id, author_id, body) VALUES ($1, $2, $3, 'audited')`, [TENANT_A, ticket.id, ADMIN_A]);
      assert.equal(await count(c, `SELECT count(*) n FROM audit_log WHERE entity_type = 'ticket_comment'`), before + 1);
    });
  });

  test('the worker role reads running SLA clocks across tenants but no tickets', async () => {
    await as({}, async (c) => {
      await c.query('SET LOCAL ROLE itsm_worker');
      await c.query(`SELECT count(*) FROM sla_instance WHERE state = 'running'`);
      await assert.rejects(c.query('SELECT count(*) FROM ticket'), /permission denied/);
    });
  });

  test('every tenant table enforces RLS', async () => {
    await owner.query('SELECT app.assert_tenant_rls()');
  });
});
