/**
 * Escalation policies: what they look like, whether they are valid, and which
 * step comes next. No database access, so all of it is unit-tested.
 *
 * A policy is a list of steps. A step is started either by an SLA clock
 * reaching a percentage of its target, or by the previous step staying
 * unacknowledged for some minutes. Acknowledging stops the waiting; a later SLA
 * milestone starts it again, because the situation has got worse.
 */
import { PolicyTarget, policyMatches } from '../sla/sla.service';

export const ROLES = ['tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin'] as const;

/**
 * People are named by their relationship to the ticket, so policies survive staff changes.
 *   assignee          who is working on it
 *   group             its assignment group; the lowest tier if it has none
 *   next_group        the group its group escalates to
 *   assignee_manager  the assignee's manager
 *   role:<role>       everyone with that role
 */
export type Target = string;
const TARGET = new RegExp(`^(assignee|group|next_group|assignee_manager|role:(${ROLES.join('|')}))$`);

export type When = { sla: number } | { unacknowledged: number };

export interface Step {
  when: When;
  notify: Target[];
  /** Also move the ticket to the next group. Default is to add people, not to take the ticket away. */
  transfer?: boolean;
}

export interface Policy {
  name: string;
  match: Record<string, unknown>;
  businessHours: boolean;
  requireNote: boolean;
  steps: Step[];
  fallback: Target[];
}

export const isSla = (w: When): w is { sla: number } => 'sla' in w;

const MATCH_KEYS = ['type', 'priority', 'impact', 'urgency', 'category', 'channel'];
const isInt = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Every problem with a policy, in words an administrator can act on. Empty = valid. */
export function validatePolicy(p: Policy, slaPercents: number[]): string[] {
  const errors: string[] = [];
  if (!p.name?.trim() || p.name.length > 120) errors.push('Give the policy a name of up to 120 characters');
  for (const key of Object.keys(p.match ?? {})) if (!MATCH_KEYS.includes(key)) errors.push(`Unknown condition "${key}"`);
  if (!Array.isArray(p.steps) || p.steps.length < 1 || p.steps.length > 12) return [...errors, 'A policy needs between 1 and 12 steps'];

  let lastPercent = 0;
  p.steps.forEach((s, i) => {
    const n = `Step ${i + 1}`;
    if (s?.when && isSla(s.when)) {
      if (!slaPercents.includes(s.when.sla)) errors.push(`${n}: SLA percentage must be one of ${slaPercents.join(', ')}`);
      if (s.when.sla <= lastPercent) errors.push(`${n}: SLA percentages must increase from step to step`);
      lastPercent = s.when.sla;
    } else if (s?.when && isInt((s.when as { unacknowledged: number }).unacknowledged, 1, 10_080)) {
      if (i === 0) errors.push('Step 1 must start from an SLA percentage');
    } else errors.push(`${n}: choose an SLA percentage, or 1 to 10080 minutes without acknowledgement`);
    if (!Array.isArray(s?.notify) || s.notify.length === 0) errors.push(`${n}: choose at least one person or group to alert`);
    else for (const t of s.notify) if (!TARGET.test(t)) errors.push(`${n}: unknown target "${t}"`);
    if (s?.transfer && !s.notify?.includes('next_group')) errors.push(`${n}: moving the ticket needs "next group" among those alerted`);
  });

  if (!Array.isArray(p.fallback) || p.fallback.length === 0) errors.push('Choose who is alerted when a step reaches nobody');
  else for (const t of p.fallback) if (!/^role:/.test(t) || !TARGET.test(t)) errors.push(`Fallback must be a role, not "${t}"`);
  return errors;
}

export function selectPolicy<T extends { match: Record<string, unknown>; sortOrder: number }>(policies: T[], target: PolicyTarget): T | null {
  return [...policies].sort((a, b) => a.sortOrder - b.sortOrder).find((p) => policyMatches(p.match, target)) ?? null;
}

/** Index of the step an SLA milestone starts, or -1. */
export const slaStep = (steps: Step[], percent: number): number => steps.findIndex((s) => isSla(s.when) && s.when.sla === percent);

/** The waiting step that follows, if the next step is one. */
export function waitingStep(steps: Step[], index: number): { index: number; minutes: number } | null {
  const next = steps[index + 1];
  return next && !isSla(next.when) ? { index: index + 1, minutes: next.when.unacknowledged } : null;
}

/** Id of the first node of a cycle that setting `id -> next` would create, or null. `edges` maps id -> next id. */
export function findCycle(edges: Map<string, string | null>, id: string, next: string | null): string | null {
  const seen = new Set([id]);
  for (let at = next; at; at = edges.get(at) ?? null) {
    if (seen.has(at)) return at;
    seen.add(at);
  }
  return null;
}

// ------------------------------------------------------------ templates ----

type Template = { title: string; description: string; policies: Policy[] };
const P = (name: string, match: Record<string, unknown>, businessHours: boolean, steps: Step[], fallback: Target[], requireNote = false): Policy => ({
  name, match, businessHours, requireNote, steps, fallback,
});
const LEADERS: Target[] = ['role:change_manager', 'role:tenant_admin'];

export const TEMPLATES: Record<'small' | 'midsize' | 'regulated', Template> = {
  small: {
    title: 'Small team',
    description: 'One group, then the administrator. No tiers.',
    policies: [
      P('All tickets', {}, false, [
        { when: { sla: 75 }, notify: ['group'] },
        { when: { sla: 100 }, notify: ['group', 'role:tenant_admin'] },
        { when: { unacknowledged: 60 }, notify: ['role:tenant_admin'] },
      ], ['role:tenant_admin']),
    ],
  },
  midsize: {
    title: 'Mid-size IT',
    description: 'Service desk, then specialists, then management. Low priorities wait for working hours.',
    policies: [
      P('Priority 1', { priority: [1] }, false, [
        { when: { sla: 75 }, notify: ['group'] },
        { when: { sla: 90 }, notify: ['next_group', 'assignee_manager'] },
        { when: { sla: 100 }, notify: ['next_group', 'role:change_manager'] },
        { when: { unacknowledged: 15 }, notify: ['next_group', 'role:change_manager'], transfer: true },
        { when: { unacknowledged: 15 }, notify: ['role:tenant_admin'] },
      ], LEADERS),
      P('Priority 2', { priority: [2] }, true, [
        { when: { sla: 90 }, notify: ['next_group'] },
        { when: { sla: 100 }, notify: ['next_group', 'assignee_manager'] },
        { when: { unacknowledged: 30 }, notify: ['role:change_manager'] },
      ], LEADERS),
      P('Everything else', {}, true, [
        { when: { sla: 90 }, notify: ['group'] },
        { when: { sla: 100 }, notify: ['next_group'] },
        { when: { unacknowledged: 240 }, notify: ['role:change_manager'] },
      ], LEADERS),
    ],
  },
  regulated: {
    title: 'Regulated organisation',
    description: 'Earlier management involvement, and every acknowledgement needs a written note.',
    policies: [
      P('Priority 1 and 2', { priority: [1, 2] }, false, [
        { when: { sla: 75 }, notify: ['group', 'assignee_manager'] },
        { when: { sla: 90 }, notify: ['next_group', 'role:change_manager'] },
        { when: { sla: 100 }, notify: ['next_group', 'role:change_manager', 'role:tenant_admin'] },
        { when: { unacknowledged: 15 }, notify: ['next_group', 'role:change_manager'], transfer: true },
        { when: { unacknowledged: 15 }, notify: ['role:tenant_admin'] },
      ], LEADERS, true),
      P('Everything else', {}, true, [
        { when: { sla: 90 }, notify: ['next_group'] },
        { when: { sla: 100 }, notify: ['next_group', 'role:change_manager'] },
        { when: { unacknowledged: 120 }, notify: ['role:tenant_admin'] },
      ], LEADERS, true),
    ],
  },
};
