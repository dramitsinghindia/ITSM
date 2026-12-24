'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { escalationApi } from '@/lib/api';
import type { EscalationPolicy, EscalationSettings, EscalationStep } from '@/lib/types';

const TARGETS: Array<[string, string]> = [
  ['assignee', 'Assignee'],
  ['group', "Ticket's group"],
  ['next_group', 'Next group'],
  ['assignee_manager', "Assignee's manager"],
  ['role:tier2_specialist', 'Specialists'],
  ['role:change_manager', 'Change managers'],
  ['role:tenant_admin', 'Administrators'],
];
const FALLBACKS = TARGETS.filter(([id]) => id.startsWith('role:'));
const field = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

function describe(match: Record<string, unknown>): string {
  const parts = Object.entries(match).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(' or ') : String(v)}`);
  return parts.length ? `Tickets with ${parts.join(' and ')}` : 'All other tickets';
}

function Checks({ options, value, onChange, legend }: { options: Array<[string, string]>; value: string[]; onChange: (v: string[]) => void; legend: string }) {
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
      <legend className="mb-1 text-xs text-muted-foreground">{legend}</legend>
      {options.map(([id, label]) => (
        <label key={id} className="flex items-center gap-1.5">
          <input type="checkbox" checked={value.includes(id)} onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((x) => x !== id))} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

function PolicyEditor({ policy, percents, onSave }: { policy: EscalationPolicy; percents: number[]; onSave: (p: EscalationPolicy) => Promise<void> }) {
  const [draft, setDraft] = useState(policy);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(policy), [policy]);

  const changed = JSON.stringify(draft) !== JSON.stringify(policy);
  const setStep = (i: number, step: EscalationStep) => setDraft((d) => ({ ...d, steps: d.steps.map((s, x) => (x === i ? step : s)) }));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{policy.name}</CardTitle>
        <p className="text-sm text-muted-foreground">{describe(policy.match)}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <ol className="space-y-3">
          {draft.steps.map((s, i) => {
            const sla = 'sla' in s.when;
            return (
              <li key={i} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{i + 1}.</span>
                  <select
                    aria-label={`Step ${i + 1} trigger`}
                    className={field}
                    value={sla ? 'sla' : 'wait'}
                    onChange={(e) => setStep(i, { ...s, when: e.target.value === 'sla' ? { sla: 100 } : { unacknowledged: 30 } })}
                  >
                    <option value="sla">When SLA time used reaches</option>
                    {i > 0 && <option value="wait">If nobody acknowledges within</option>}
                  </select>
                  {'sla' in s.when ? (
                    <select aria-label={`Step ${i + 1} SLA percentage`} className={field} value={s.when.sla} onChange={(e) => setStep(i, { ...s, when: { sla: Number(e.target.value) } })}>
                      {percents.map((p) => (
                        <option key={p} value={p}>{p === 100 ? '100% (deadline missed)' : `${p}%`}</option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <Input aria-label={`Step ${i + 1} minutes`} type="number" min={1} max={10080} className="w-24" value={s.when.unacknowledged} onChange={(e) => setStep(i, { ...s, when: { unacknowledged: Number(e.target.value) } })} />
                      minutes
                    </>
                  )}
                  <Button variant="ghost" size="icon" className="ml-auto" aria-label={`Remove step ${i + 1}`} disabled={draft.steps.length === 1} onClick={() => setDraft((d) => ({ ...d, steps: d.steps.filter((_, x) => x !== i) }))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="mt-2 space-y-2">
                  <Checks legend="Alert" options={TARGETS} value={s.notify} onChange={(notify) => setStep(i, { ...s, notify, transfer: s.transfer && notify.includes('next_group') })} />
                  {s.notify.includes('next_group') && (
                    <label className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" checked={!!s.transfer} onChange={(e) => setStep(i, { ...s, transfer: e.target.checked })} />
                      Also move the ticket to the next group
                    </label>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={draft.steps.length >= 12} onClick={() => setDraft((d) => ({ ...d, steps: [...d.steps, { when: { unacknowledged: 30 }, notify: ['role:tenant_admin'] }] }))}>
          <Plus className="h-4 w-4" /> Add step
        </Button>
        <Checks legend="If a step reaches nobody, alert" options={FALLBACKS} value={draft.fallback} onChange={(fallback) => setDraft((d) => ({ ...d, fallback }))} />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={draft.businessHours} onChange={(e) => setDraft((d) => ({ ...d, businessHours: e.target.checked }))} />
            Count waiting time in working hours only
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={draft.requireNote} onChange={(e) => setDraft((d) => ({ ...d, requireNote: e.target.checked }))} />
            Acknowledging needs a note
          </label>
          <div className="ml-auto flex gap-2">
            {changed && <Button variant="ghost" size="sm" onClick={() => setDraft(policy)}>Undo</Button>}
            <Button
              size="sm"
              disabled={!changed || saving}
              onClick={async () => {
                setSaving(true);
                await onSave(draft);
                setSaving(false);
              }}
            >
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export default function EscalationSettingsPage() {
  const [data, setData] = useState<EscalationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);

  const run = useCallback(async (action: () => Promise<EscalationSettings>, message = true) => {
    setError(null);
    setSaved(false);
    try {
      setData(await action());
      setSaved(message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work');
    }
  }, []);

  useEffect(() => {
    void run(escalationApi.settings, false);
  }, [run]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Escalation</h1>
        <p className="text-sm text-muted-foreground">
          Who is alerted, and when, if a ticket runs late or nobody responds. Changes apply to new escalations; ones already running keep their rules.
        </p>
      </header>

      {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</div>}
      {saved && !error && <div role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">Saved.</div>}
      {!data && !error && <p className="text-sm text-muted-foreground">Loading…</p>}

      {data && (
        <>
          {data.warnings.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {data.warnings.map((w) => (
                <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {w}</li>
              ))}
            </ul>
          )}

          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Start from a template</CardTitle></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-3">
              {data.templates.map((t) => (
                <div key={t.id} className="flex flex-col rounded-lg border p-3">
                  <p className="text-sm font-medium">{t.title}</p>
                  <p className="mt-1 flex-1 text-xs text-muted-foreground">{t.description}</p>
                  {confirming === t.id ? (
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" variant="destructive" onClick={() => { setConfirming(null); void run(() => escalationApi.applyTemplate(t.id)); }}>Replace current rules</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="outline" className="mt-3" onClick={() => (data.policies.length ? setConfirming(t.id) : void run(() => escalationApi.applyTemplate(t.id)))}>Use this</Button>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>

          {data.policies.map((p) => (
            <PolicyEditor key={p.id} policy={p} percents={data.slaPercents} onSave={(d) => run(() => escalationApi.savePolicy(d))} />
          ))}

          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-base">Next group</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {data.groups.map((g) => (
                  <label key={g.id} className="flex items-center justify-between gap-3 text-sm">
                    <span>{g.name} <span className="text-xs text-muted-foreground">tier {g.tier}, {g.members} people</span></span>
                    <select className={field} value={g.nextGroupId ?? ''} onChange={(e) => void run(() => escalationApi.setNextGroup(g.id, e.target.value || null))}>
                      <option value="">Management</option>
                      {data.groups.filter((o) => o.id !== g.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </label>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-3"><CardTitle className="text-base">Managers</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {data.staff.map((u) => (
                  <label key={u.id} className="flex items-center justify-between gap-3 text-sm">
                    <span>{u.name}</span>
                    <select className={field} value={u.managerId ?? ''} onChange={(e) => void run(() => escalationApi.setManager(u.id, e.target.value || null))}>
                      <option value="">None</option>
                      {data.staff.filter((o) => o.id !== u.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </label>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
