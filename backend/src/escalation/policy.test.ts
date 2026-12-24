import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Policy, TEMPLATES, findCycle, selectPolicy, slaStep, validatePolicy, waitingStep } from './policy';

const PERCENTS = [75, 90, 100];
const good = (): Policy => structuredClone(TEMPLATES.midsize.policies[0]);
const target = (over = {}) => ({ type: 'incident', priority: 3, impact: 2, urgency: 2, category: null, channel: 'portal', ...over });

test('every template is valid and ends with a policy that matches any ticket', () => {
  for (const [name, t] of Object.entries(TEMPLATES)) {
    for (const p of t.policies) assert.deepEqual(validatePolicy(p, PERCENTS), [], `${name}: ${p.name}`);
    assert.deepEqual(t.policies[t.policies.length - 1].match, {}, `${name} leaves some tickets uncovered`);
  }
});

test('mistakes are reported in words', () => {
  const has = (change: (p: Policy) => void, re: RegExp) => {
    const p = good();
    change(p);
    assert.match(validatePolicy(p, PERCENTS).join('; '), re);
  };
  has((p) => (p.steps = []), /between 1 and 12 steps/);
  has((p) => (p.steps = p.steps.slice(3)), /Step 1 must start from an SLA percentage/);
  has((p) => (p.steps[0].when = { sla: 60 }), /must be one of 75, 90, 100/);
  has((p) => (p.steps[1].when = { sla: 75 }), /must increase/);
  has((p) => (p.steps[3].when = { unacknowledged: 0 }), /1 to 10080 minutes/);
  has((p) => (p.steps[0].notify = []), /at least one person or group/);
  has((p) => (p.steps[0].notify = ['role:king']), /unknown target "role:king"/);
  has((p) => (p.steps[3].notify = ['group']), /needs "next group"/);
  has((p) => (p.fallback = []), /reaches nobody/);
  has((p) => (p.fallback = ['next_group']), /must be a role/);
  has((p) => (p.match = { prioirty: [1] }), /Unknown condition "prioirty"/);
});

test('the first matching policy wins', () => {
  const policies = TEMPLATES.midsize.policies.map((p, i) => ({ ...p, sortOrder: i }));
  assert.equal(selectPolicy(policies, target({ priority: 1 }))?.name, 'Priority 1');
  assert.equal(selectPolicy(policies, target({ priority: 4 }))?.name, 'Everything else');
  assert.equal(selectPolicy([policies[0]], target()), null);
});

test('SLA milestones find their step, and waiting steps follow on', () => {
  const { steps } = good();
  assert.equal(slaStep(steps, 90), 1);
  assert.equal(slaStep(steps, 50), -1);
  assert.equal(waitingStep(steps, 0), null); // 90% is a milestone, not a wait
  assert.deepEqual(waitingStep(steps, 2), { index: 3, minutes: 15 });
  assert.equal(waitingStep(steps, 4), null);
});

test('escalation loops are detected', () => {
  const edges = new Map<string, string | null>([['a', 'b'], ['b', 'c'], ['c', null]]);
  assert.equal(findCycle(edges, 'c', 'a'), 'c');
  assert.equal(findCycle(edges, 'a', 'a'), 'a');
  assert.equal(findCycle(edges, 'c', null), null);
  assert.equal(findCycle(edges, 'd', 'a'), null);
});
