import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationsFor, TicketContext } from './notification-rules';
import { backoffMs, OutboxEvent } from './types';

const REQUESTER = 'req';
const AGENT = 'agent';
const ALICE = 'alice';
const BOB = 'bob';

const ticket = (over: Partial<TicketContext> = {}): TicketContext => ({
  id: 't1',
  number: 'INC-000042',
  title: 'VPN down',
  type: 'incident',
  status: 'assigned',
  priority: 3,
  requesterId: REQUESTER,
  assigneeId: null,
  assignmentGroupName: 'Infrastructure',
  groupMemberIds: [ALICE, BOB],
  ...over,
});

const event = (type: string, payload: Record<string, unknown> = {}): OutboxEvent => ({
  id: 'e1', tenantId: 'x', type, entityType: 'ticket', entityId: 't1', payload, attempts: 0, createdAt: new Date(),
});

test('new unassigned ticket notifies the group, not its creator; low priority stays out of chat', () => {
  const n = notificationsFor(event('ticket.created', { createdBy: ALICE }), ticket());
  assert.deepEqual(n.inApp[0].userIds, [BOB]);
  assert.equal(n.chat, null);
});

test('new P1 assigned to someone notifies only the assignee, emails them, and posts to chat', () => {
  const n = notificationsFor(event('ticket.created', { createdBy: REQUESTER }), ticket({ priority: 1, assigneeId: AGENT }));
  assert.deepEqual(n.inApp[0].userIds, [AGENT]);
  assert.deepEqual(n.email[0].userIds, [AGENT]);
  assert.match(n.chat ?? '', /New P1 incident: INC-000042/);
});

test('status changes are reported to the requester, never to whoever made them', () => {
  const byAgent = notificationsFor(event('ticket.status_changed', { actorId: AGENT, from: 'in_progress', to: 'resolved' }), ticket());
  assert.deepEqual(byAgent.inApp[0].userIds, [REQUESTER]);
  assert.equal(byAgent.inApp[0].title, 'INC-000042 is now Resolved');
  assert.equal(byAgent.email.length, 1);

  const byRequester = notificationsFor(event('ticket.status_changed', { actorId: REQUESTER, from: 'new', to: 'cancelled' }), ticket());
  assert.equal(byRequester.inApp.length, 0);
});

test('a reopened ticket alerts the people working it', () => {
  const n = notificationsFor(event('ticket.status_changed', { actorId: REQUESTER, from: 'resolved', to: 'in_progress' }), ticket({ assigneeId: AGENT }));
  assert.deepEqual(n.inApp.map((m) => m.userIds), [[AGENT]]);
});

test('work notes never reach the requester; public replies do', () => {
  const note = notificationsFor(event('ticket.commented', { actorId: ALICE, internal: true, excerpt: 'checked logs' }), ticket());
  assert.deepEqual(note.inApp[0].userIds, [BOB]);
  assert.ok(!note.inApp.some((m) => m.userIds.includes(REQUESTER)));
  assert.equal(note.email.length, 0);

  const reply = notificationsFor(event('ticket.commented', { actorId: ALICE, internal: false, excerpt: 'try again' }), ticket());
  assert.deepEqual(reply.inApp[0].userIds, [REQUESTER]);

  const customer = notificationsFor(event('ticket.commented', { actorId: REQUESTER, internal: false, excerpt: 'still broken' }), ticket({ assigneeId: AGENT }));
  assert.deepEqual(customer.inApp[0].userIds, [AGENT]);
  assert.equal(customer.inApp[0].title, 'Customer replied on INC-000042');
});

test('SLA breach alerts assignee and group, emails them, and always posts to chat', () => {
  const n = notificationsFor(event('sla.breached', { metric: 'resolution' }), ticket({ assigneeId: AGENT }));
  assert.deepEqual(n.inApp[0].userIds.sort(), [AGENT, ALICE, BOB].sort());
  assert.match(n.chat ?? '', /SLA breached \(resolution\)/);
});

test('SLA warnings reach chat only for P1/P2 at 90%', () => {
  assert.equal(notificationsFor(event('sla.warning', { threshold: 75, metric: 'response' }), ticket({ priority: 1 })).chat, null);
  assert.ok(notificationsFor(event('sla.warning', { threshold: 90, metric: 'response' }), ticket({ priority: 1 })).chat);
  assert.equal(notificationsFor(event('sla.warning', { threshold: 90, metric: 'response' }), ticket({ priority: 4 })).chat, null);
});

test('events without notification rules produce nothing', () => {
  const n = notificationsFor(event('sla.started'), ticket());
  assert.deepEqual(n, { inApp: [], chat: null, email: [] });
});

test('retry backoff doubles from 10s, caps at one hour, with bounded jitter', () => {
  const mid = () => 0.5;
  assert.equal(backoffMs(1, mid), 10_000);
  assert.equal(backoffMs(2, mid), 20_000);
  assert.equal(backoffMs(4, mid), 80_000);
  assert.equal(backoffMs(20, mid), 3_600_000);
  assert.ok(backoffMs(1, () => 0) >= 8_000 && backoffMs(1, () => 0.999) <= 12_000);
});

test('an escalation reaches exactly the people the engine chose, and says how to stop it', () => {
  const n = notificationsFor(event('ticket.escalated', { level: 2, recipients: [BOB], reason: 'Nobody reacted', note: 'VIP waiting' }), ticket({ priority: 1 }));
  assert.deepEqual(n.inApp.map((m) => m.userIds), [[BOB]]);
  assert.match(n.inApp[0].body, /Nobody reacted\. Reason: VIP waiting/);
  assert.match(n.email[0].text, /I have this/);
  assert.match(n.chat ?? '', /Escalation level 2/);
  assert.equal(notificationsFor(event('ticket.escalated', { level: 1, recipients: [] }), ticket()).inApp.length, 0);
});

test('messages about restricted tickets carry no comment or reason text', () => {
  const secret = ticket({ restricted: true, title: 'Restricted ticket', priority: 1 });
  const all = [
    notificationsFor(event('ticket.commented', { actorId: ALICE, excerpt: 'medical details' }), secret),
    notificationsFor(event('ticket.commented', { actorId: ALICE, internal: true, excerpt: 'medical details' }), secret),
    notificationsFor(event('ticket.escalated', { level: 1, recipients: [BOB], reason: 'Escalated', note: 'medical details' }), secret),
  ];
  assert.doesNotMatch(JSON.stringify(all), /medical/);
});
