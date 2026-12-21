import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { ItomSyncConsumer } from './itom-sync.consumer';
import type { Database } from '../tickets/database.module';
import type { OutboxEvent } from './types';

function makeMockDb(row: Record<string, unknown>): Database {
  return {
    withTenant: async (_tenantId, fn) => {
      const tx = {
        query: async () => ({ rows: [row], rowCount: 1 }),
      } as unknown as Parameters<typeof fn>[0];
      return fn(tx);
    },
  } as unknown as Database;
}

describe('ItomSyncConsumer', () => {
  it('syncs change in_progress to ITOM maintenance + change freeze, and removes on resolved', async () => {
    const calls: Array<{ method: string; url: string; body: any }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        calls.push({
          method: req.method || 'GET',
          url: req.url || '/',
          body: raw ? JSON.parse(raw) : null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });

    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    const prevPipe = process.env.ITOM_PIPELINE_URL;
    const prevOrch = process.env.ITOM_ORCHESTRATOR_URL;
    process.env.ITOM_PIPELINE_URL = `http://127.0.0.1:${port}`;
    process.env.ITOM_ORCHESTRATOR_URL = `http://127.0.0.1:${port}`;

    try {
      const db = makeMockDb({
        id: '11111111-1111-1111-1111-111111111111',
        number: 'CHG-000042',
        type: 'change',
        status: 'in_progress',
        title: 'Upgrade db-orders cluster',
        category: 'infrastructure',
        risk_level: 'high',
        ci_names: ['db-orders'],
      });
      const consumer = new ItomSyncConsumer(db);
      assert.equal(consumer.handles('ticket.status_changed'), true);

      const evtOpen: OutboxEvent = {
        id: '1',
        tenantId: 't1',
        type: 'ticket.status_changed',
        entityType: 'ticket',
        entityId: '11111111-1111-1111-1111-111111111111',
        payload: { to: 'in_progress' },
        attempts: 0,
        createdAt: new Date(),
      };
      await consumer.handle(evtOpen);
      assert.equal(calls.some((c) => c.method === 'POST' && c.url === '/v1/maintenance' && c.body.ci_id === 'db-orders'), true);
      assert.equal(calls.some((c) => c.method === 'POST' && c.url === '/v1/change-freezes' && c.body.frozen === true), true);

      const evtClose: OutboxEvent = {
        id: '2',
        tenantId: 't1',
        type: 'ticket.status_changed',
        entityType: 'ticket',
        entityId: '11111111-1111-1111-1111-111111111111',
        payload: { to: 'resolved' },
        attempts: 0,
        createdAt: new Date(),
      };
      await consumer.handle(evtClose);
      assert.equal(
        calls.some((c) => c.method === 'DELETE' && c.url === '/v1/maintenance/chg-11111111-1111-1111-1111-111111111111'),
        true,
      );
      assert.equal(calls.some((c) => c.method === 'POST' && c.url === '/v1/change-freezes' && c.body.frozen === false), true);
    } finally {
      process.env.ITOM_PIPELINE_URL = prevPipe;
      process.env.ITOM_ORCHESTRATOR_URL = prevOrch;
      srv.close();
    }
  });
});
