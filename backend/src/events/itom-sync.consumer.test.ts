import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { ItomSyncConsumer } from './itom-sync.consumer';
import type { Database } from '../tickets/database.module';
import { DependencyUnavailableError, MAX_WAIT_MS, OutboxEvent, shouldWait, waitMs } from './types';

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
      const change = {
        id: '11111111-1111-1111-1111-111111111111',
        number: 'CHG-000042',
        type: 'change',
        status: 'in_progress',
        title: 'Upgrade db-orders cluster',
        category: 'infrastructure',
        risk_level: 'high',
        ci_names: ['db-orders'],
      };
      const consumer = new ItomSyncConsumer(makeMockDb(change));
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
      change.status = 'resolved';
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

  it('a failing (HTTP 500) ITOM uses normal retries, not waiting', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"boom"}');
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
        (e: Error) => /transient HTTP 500/.test(e.message) && !(e instanceof DependencyUnavailableError),
      );
    } finally {
      process.env.ITOM_PIPELINE_URL = prevPipe;
      process.env.ITOM_ORCHESTRATOR_URL = prevOrch;
      srv.close();
    }
  });

  const changeRow = (status: string) => ({ id: 'c1', number: 'CHG-1', type: 'change', status, title: 'x', category: null, risk_level: 'high', ci_names: ['db-orders'] });
  const statusEvent = (to: string): OutboxEvent => ({
    id: `e-${to}`, tenantId: 't1', type: 'ticket.status_changed', entityType: 'ticket', entityId: 'c1', payload: { to }, attempts: 0, createdAt: new Date(),
  });

  async function withItom(respond: (res: http.ServerResponse) => void, fn: (calls: string[], stop: () => Promise<void>) => Promise<void>) {
    const calls: string[] = [];
    const srv = http.createServer((req, res) => { calls.push(`${req.method} ${req.url}`); respond(res); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const prev = [process.env.ITOM_PIPELINE_URL, process.env.ITOM_ORCHESTRATOR_URL];
    process.env.ITOM_PIPELINE_URL = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    process.env.ITOM_ORCHESTRATOR_URL = '';
    const stop = () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); });
    try {
      await fn(calls, stop);
    } finally {
      await stop();
      [process.env.ITOM_PIPELINE_URL, process.env.ITOM_ORCHESTRATOR_URL] = prev;
    }
  }

  it('reports ITOM as offline when nothing is listening', async () => {
    await withItom((res) => res.end('{}'), async (_calls, stop) => {
      await stop();
      await assert.rejects(() => new ItomSyncConsumer(makeMockDb(changeRow('in_progress'))).handle(statusEvent('in_progress')), DependencyUnavailableError);
    });
  });

  it('treats 503 as offline and does not call again during the cooldown', async () => {
    await withItom((res) => { res.statusCode = 503; res.end(); }, async (calls) => {
      const consumer = new ItomSyncConsumer(makeMockDb(changeRow('in_progress')));
      await assert.rejects(() => consumer.handle(statusEvent('in_progress')), DependencyUnavailableError);
      await assert.rejects(() => consumer.handle(statusEvent('in_progress')), DependencyUnavailableError);
      assert.equal(calls.length, 1);
    });
  });

  it('does not open a window for a change that finished during the outage, nor remove one for a reopened change', async () => {
    await withItom((res) => res.end('{}'), async (calls) => {
      await new ItomSyncConsumer(makeMockDb(changeRow('resolved'))).handle(statusEvent('in_progress'));
      await new ItomSyncConsumer(makeMockDb(changeRow('in_progress'))).handle(statusEvent('resolved'));
      assert.deepEqual(calls, []);
    });
  });

  it('events wait only for outages, and not for longer than a week', () => {
    const down = new DependencyUnavailableError('ITOM', 'ECONNREFUSED');
    const now = Date.now();
    assert.equal(shouldWait([down], new Date(now), now), true);
    assert.equal(shouldWait([down, new Error('chat: 500')], new Date(now), now), false);
    assert.equal(shouldWait([], new Date(now), now), false);
    assert.equal(shouldWait([down], new Date(now - MAX_WAIT_MS - 1), now), false);
    assert.equal(waitMs(() => 0.5), 60_000);
  });
});
