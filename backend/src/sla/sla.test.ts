import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALWAYS_ON, BusinessCalendar, addBusinessMs, businessMsBetween, isBusinessTime, validateCalendar } from './business-calendar';
import { SlaInstance, SlaPolicyCandidate, completeClock, elapsedAt, pauseClock, policyMatches, resumeClock, retargetClock, selectPolicies, SlaService, startClock, timersFor } from './sla.service';

const H = 3_600_000;
const nineToFive = [{ start: '09:00', end: '17:00' }];
const weekdays = { 1: nineToFive, 2: nineToFive, 3: nineToFive, 4: nineToFive, 5: nineToFive };

const IST: BusinessCalendar = { id: 'ist', timezone: 'Asia/Kolkata', week: weekdays, holidays: new Set(['2026-11-19']) };
const LONDON: BusinessCalendar = { id: 'lon', timezone: 'Europe/London', week: weekdays, holidays: new Set() };
const NY: BusinessCalendar = { id: 'ny', timezone: 'America/New_York', week: weekdays, holidays: new Set() };

const at = (iso: string) => Date.parse(iso);
const base = { id: 's1', tenantId: 't1', ticketId: 'k1', metric: 'resolution' as const, calendarId: 'ist' };

test('deadline inside the same working day', () => {
  // Tue 17 Nov 2026 10:00 IST + 4h = 14:00 IST
  assert.equal(addBusinessMs(IST, at('2026-11-17T10:00:00+05:30'), 4 * H), at('2026-11-17T14:00:00+05:30'));
});

test('deadline rolls over night, holiday and weekend', () => {
  // Wed 18 Nov 15:00 IST + 8h: 2h Wed, Thu 19 is a holiday, 6h Fri -> Fri 15:00
  assert.equal(addBusinessMs(IST, at('2026-11-18T15:00:00+05:30'), 8 * H), at('2026-11-20T15:00:00+05:30'));
  // Fri 16:00 + 2h -> Mon 10:00
  assert.equal(addBusinessMs(IST, at('2026-11-20T16:00:00+05:30'), 2 * H), at('2026-11-23T10:00:00+05:30'));
});

test('a ticket opened out of hours starts at the next opening', () => {
  const sat = at('2026-11-21T22:00:00+05:30');
  assert.equal(isBusinessTime(IST, sat), false);
  assert.equal(addBusinessMs(IST, sat, 0), at('2026-11-23T09:00:00+05:30'));
  assert.equal(addBusinessMs(IST, sat, 1 * H), at('2026-11-23T10:00:00+05:30'));
});

test('a target that ends exactly at closing time is due at closing, not next morning', () => {
  assert.equal(addBusinessMs(IST, at('2026-11-17T09:00:00+05:30'), 8 * H), at('2026-11-17T17:00:00+05:30'));
});

test('businessMsBetween is the inverse of addBusinessMs', () => {
  const from = at('2026-11-17T11:17:00+05:30');
  for (const ms of [1, 30 * 60_000, 5 * H, 8 * H, 23 * H, 100 * H]) {
    assert.equal(businessMsBetween(IST, from, addBusinessMs(IST, from, ms)), ms);
  }
  assert.equal(businessMsBetween(IST, from, from - 1), 0);
});

test('DST: wall-clock hours hold across spring-forward and fall-back', () => {
  // UK clocks go forward Sun 29 Mar 2026. Fri 27 Mar 16:00 GMT + 2h -> Mon 30 Mar 10:00 BST (09:00 UTC).
  assert.equal(addBusinessMs(LONDON, at('2026-03-27T16:00:00Z'), 2 * H), at('2026-03-30T09:00:00Z'));
  // US clocks go back Sun 1 Nov 2026. Fri 30 Oct 16:00 EDT + 2h -> Mon 2 Nov 10:00 EST (15:00 UTC).
  assert.equal(addBusinessMs(NY, at('2026-10-30T20:00:00Z'), 2 * H), at('2026-11-02T15:00:00Z'));
  // A full working day is 8h on both sides of a transition.
  assert.equal(businessMsBetween(LONDON, at('2026-03-27T00:00:00Z'), at('2026-03-31T00:00:00Z')), 16 * H);
});

test('24x7 calendar is plain wall-clock time, including across DST-free UTC', () => {
  const from = at('2026-11-17T04:44:00Z');
  assert.equal(addBusinessMs(ALWAYS_ON, from, 49 * H), from + 49 * H);
  assert.equal(businessMsBetween(ALWAYS_ON, from, from + 49 * H), 49 * H);
});

test('split shifts and validation', () => {
  const split: BusinessCalendar = {
    id: 'split', timezone: 'UTC', holidays: new Set(),
    week: { 1: [{ start: '08:00', end: '12:00' }, { start: '13:00', end: '17:00' }] },
  };
  validateCalendar(split);
  // Mon 16 Nov 2026 11:00 + 2h skips the lunch hour -> 14:00
  assert.equal(addBusinessMs(split, at('2026-11-16T11:00:00Z'), 2 * H), at('2026-11-16T14:00:00Z'));
  assert.throws(() => validateCalendar({ ...split, week: {} }), /no working time/);
  assert.throws(() => validateCalendar({ ...split, week: { 1: [{ start: '08:00', end: '12:00' }, { start: '11:00', end: '14:00' }] } }), /overlap/);
  assert.throws(() => validateCalendar({ ...split, timezone: 'Mars/Olympus' }));
});

test('pause stops the clock and resume pushes the deadline out by the paused working time', () => {
  const t0 = at('2026-11-17T10:00:00+05:30');
  let sla: SlaInstance = startClock(base, 8 * H, IST, t0);
  assert.equal(sla.dueAt, at('2026-11-18T10:00:00+05:30'));

  const t1 = at('2026-11-17T12:00:00+05:30'); // 2h used
  sla = pauseClock(sla, IST, t1);
  assert.equal(sla.state, 'paused');
  assert.equal(sla.elapsedMs, 2 * H);
  assert.equal(sla.dueAt, null);
  // Time passing while paused consumes nothing.
  assert.equal(elapsedAt(sla, IST, at('2026-11-18T16:00:00+05:30')), 2 * H);

  const t2 = at('2026-11-18T16:00:00+05:30'); // customer replies; 6h remain
  sla = resumeClock(sla, IST, t2);
  assert.equal(sla.state, 'running');
  // 1h Wed, Thu holiday, 5h Fri -> Fri 14:00
  assert.equal(sla.dueAt, at('2026-11-20T14:00:00+05:30'));
  assert.equal(sla.generation, 3);
});

test('warning timers land at 75% and 90% of business time and skip fired thresholds', () => {
  const t0 = at('2026-11-17T09:00:00+05:30');
  const sla = startClock(base, 8 * H, IST, t0);
  const timers = timersFor(sla, IST, [75, 90]);
  assert.deepEqual(timers.map((t) => [t.job.kind, t.job.threshold, t.runAt]), [
    ['warn', 75, at('2026-11-17T15:00:00+05:30')],
    ['warn', 90, at('2026-11-17T16:12:00+05:30')],
    ['breach', 100, at('2026-11-17T17:00:00+05:30')],
  ]);
  const later = resumeClock(pauseClock({ ...sla, warnedThresholds: [75] }, IST, at('2026-11-17T15:30:00+05:30')), IST, at('2026-11-18T09:00:00+05:30'));
  assert.deepEqual(timersFor(later, IST, [75, 90]).map((t) => [t.job.threshold, t.runAt]), [
    [90, at('2026-11-18T09:42:00+05:30')],
    [100, at('2026-11-18T10:30:00+05:30')],
  ]);
  assert.deepEqual(timersFor(pauseClock(sla, IST, t0 + H), IST, [75, 90]), []);
});

test('completion is met within target and breached past it', () => {
  const t0 = at('2026-11-17T09:00:00+05:30');
  const sla = startClock(base, 4 * H, IST, t0);
  assert.equal(completeClock(sla, IST, at('2026-11-17T13:00:00+05:30')).state, 'met');
  const late = completeClock(sla, IST, at('2026-11-17T13:00:01+05:30'));
  assert.equal(late.state, 'breached');
  assert.equal(late.elapsedMs, 4 * H + 1000);
  assert.equal(completeClock(late, IST, at('2026-11-18T13:00:00+05:30')), late);
});

test('retarget on priority change keeps elapsed time', () => {
  const t0 = at('2026-11-17T09:00:00+05:30');
  const sla = startClock(base, 8 * H, IST, t0);
  const up = retargetClock(sla, IST, 4 * H, at('2026-11-17T11:00:00+05:30')); // 2h used, 2h left
  assert.equal(up.dueAt, at('2026-11-17T13:00:00+05:30'));
  const already = retargetClock(sla, IST, 1 * H, at('2026-11-17T11:00:00+05:30')); // already over
  assert.equal(already.dueAt, at('2026-11-17T11:00:00+05:30'));
});

const target = { type: 'incident', priority: 2, impact: 2, urgency: 1, category: 'network', channel: 'portal' };
const policy = (id: string, metric: 'response' | 'resolution', match: Record<string, unknown>, sortOrder: number): SlaPolicyCandidate => ({
  id, metric, match, sortOrder, calendarId: 'cal', targetMinutes: 60, warnThresholds: [75, 90],
});

test('policy match: arrays mean one-of, scalars mean equality, unknown keys never match', () => {
  assert.equal(policyMatches({}, target), true);
  assert.equal(policyMatches({ priority: [1, 2] }, target), true);
  assert.equal(policyMatches({ priority: [1] }, target), false);
  assert.equal(policyMatches({ category: 'network', urgency: 1 }, target), true);
  assert.equal(policyMatches({ category: 'email' }, target), false);
  assert.equal(policyMatches({ prioirty: [2] }, target), false);
});

test('first matching policy per metric wins by sort order', () => {
  const chosen = selectPolicies(
    [
      policy('catch-all-resp', 'response', {}, 100),
      policy('p1-resp', 'response', { priority: [1] }, 10),
      policy('p2-resp', 'response', { priority: [2] }, 20),
      policy('net-res', 'resolution', { category: 'network' }, 50),
      policy('catch-all-res', 'resolution', {}, 100),
    ],
    target,
  );
  assert.deepEqual(chosen.map((p) => p.id).sort(), ['net-res', 'p2-resp']);
  assert.deepEqual(selectPolicies([policy('p1', 'response', { priority: [1] }, 1)], target), []);
});

test('every sweep re-enqueues an overdue clock under a new job id, so a failed job cannot block it', async () => {
  const row = {
    id: 's1', tenant_id: 't1', ticket_id: 'k1', metric: 'response', calendar_id: 'c', state: 'running', target_ms: '1', elapsed_ms: '0',
    segment_started_at: new Date(0), due_at: new Date(1), paused_at: null, breached: false, warned_thresholds: [], generation: 2, warn_thresholds: [],
  };
  const ids: string[] = [];
  let now = 600_000;
  const service = new SlaService(
    { asSystem: (fn: any) => fn({ query: async () => [row] }) } as any,
    { schedule: async (id: string) => void ids.push(id) },
    {} as any,
    () => now,
  );
  await service.sweep();
  await service.sweep(); // same minute: same id, so no duplicate job
  now += 60_000;
  await service.sweep();
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
  assert.ok(ids.every((id) => !id.includes(':')), 'BullMQ job ids may not contain ":"');
});
