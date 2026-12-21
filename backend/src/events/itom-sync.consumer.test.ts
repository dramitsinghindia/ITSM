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
    const calls: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: any }> = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        calls.push({
          method: req.method || 'GET',
          url: req.url || '/',
          headers: req.headers,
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

      const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
      const evtOpen: OutboxEvent = {
        id: '1',
        tenantId: 't1',
        type: 'ticket.status_changed',
        entityType: 'ticket',
        entityId: '11111111-1111-1111-1111-111111111111',
        payload: { to: 'in_progress', traceparent: tp },
        attempts: 0,
        createdAt: new Date(),
      };
      await consumer.handle(evtOpen);
      const maintCall = calls.find((c) => c.method === 'POST' && c.url === '/v1/maintenance' && c.body.ci_id === 'db-orders');
      assert.ok(maintCall, 'expected maintenance POST');
      assert.equal(maintCall!.headers['idempotency-key'], 'itsm-outbox-1');
      assert.equal(maintCall!.headers['traceparent'], tp);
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

  it('throws on transient 5xx response so the outbox relay retries', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"error":"unavailable"}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    const prevPipe = process.env.ITOM_PIPELINE_URL;
    const prevOrch = process.env.ITOM_ORCHESTRATOR_URL;
    process.env.ITOM_PIPELINE_URL = `http://127.0.0.1:${port}`;
    process.env.ITOM_ORCHESTRATOR_URL = '';

    try {
      const db = makeMockDb({
        id: '22222222-2222-2222-2222-222222222222',
        number: 'CHG-000099',
        type: 'change',
        status: 'in_progress',
        title: 'Patch db-orders',
        category: 'infrastructure',
        risk_level: 'low',
        ci_names: ['db-orders'],
      });
      const consumer = new ItomSyncConsumer(db);
      await assert.rejects(
        () =>
          consumer.handle({
            id: 'retry-1',
            tenantId: 't1',
            type: 'ticket.status_changed',
            entityType: 'ticket',
            entityId: '22222222-2222-2222-2222-222222222222',
            payload: { to: 'in_progress' },
            attempts: 1,
            createdAt: new Date(),
          }),
        /transient HTTP 503/,
      );
    } finally {
      process.env.ITOM_PIPELINE_URL = prevPipe;
      process.env.ITOM_ORCHESTRATOR_URL = prevOrch;
      srv.close();
    }
  });
});
