'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { ticketsApi } from '@/lib/api';
import type { NewTicketInput, Ticket, TicketFormOptions, TicketType } from '@/lib/types';

const TYPES: Array<{ value: TicketType; label: string }> = [
  { value: 'incident', label: 'Incident: something is broken' },
  { value: 'request', label: 'Request: I need something' },
  { value: 'problem', label: 'Problem: root cause of incidents' },
  { value: 'change', label: 'Change: planned change' },
];

const IMPACT = [
  { value: 3, label: 'Just me' },
  { value: 2, label: 'My team or department' },
  { value: 1, label: 'The whole organisation' },
];

const URGENCY = [
  { value: 3, label: 'I can keep working' },
  { value: 2, label: 'My work is slowed down' },
  { value: 1, label: 'I cannot work at all' },
];

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

const EMPTY = { type: 'incident' as TicketType, title: '', description: '', impact: 3, urgency: 3, categoryId: '', assignmentGroupId: '' };

export function NewTicketSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (ticket: Ticket) => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const [options, setOptions] = useState<TicketFormOptions>({ categories: [], groups: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY);
    setError(null);
    ticketsApi.options().then(setOptions).catch(() => setOptions({ categories: [], groups: [] }));
  }, [open]);

  const set = <K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) => setForm((f) => ({ ...f, [key]: value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form.title.trim().length < 3) {
      setError('Give the ticket a title of at least 3 characters.');
      return;
    }
    setSaving(true);
    setError(null);
    const input: NewTicketInput = {
      type: form.type,
      title: form.title.trim(),
      description: form.description.trim() || undefined,
      impact: form.impact as 1 | 2 | 3,
      urgency: form.urgency as 1 | 2 | 3,
      categoryId: form.categoryId || undefined,
      assignmentGroupId: form.assignmentGroupId || undefined,
    };
    try {
      onCreated(await ticketsApi.create(input));
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the ticket');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-6 py-4 text-left">
          <SheetTitle>New ticket</SheetTitle>
          <SheetDescription>Priority is worked out from impact and urgency. SLA clocks start as soon as it is created.</SheetDescription>
        </SheetHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="nt-type">Type</Label>
              <select id="nt-type" className={selectClass} value={form.type} onChange={(e) => set('type', e.target.value as TicketType)}>
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nt-title">Title</Label>
              <Input id="nt-title" value={form.title} maxLength={300} onChange={(e) => set('title', e.target.value)} placeholder="Short summary, e.g. Cannot connect to VPN" required autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nt-desc">Description</Label>
              <Textarea id="nt-desc" rows={5} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="What happened, since when, any error messages" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="nt-impact">Who is affected?</Label>
                <select id="nt-impact" className={selectClass} value={form.impact} onChange={(e) => set('impact', Number(e.target.value))}>
                  {IMPACT.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nt-urgency">How urgent?</Label>
                <select id="nt-urgency" className={selectClass} value={form.urgency} onChange={(e) => set('urgency', Number(e.target.value))}>
                  {URGENCY.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="nt-category">Category</Label>
              <select id="nt-category" className={selectClass} value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)}>
                <option value="">Not sure</option>
                {options.categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            {options.groups.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="nt-group">Assignment group</Label>
                <select id="nt-group" className={selectClass} value={form.assignmentGroupId} onChange={(e) => set('assignmentGroupId', e.target.value)}>
                  <option value="">Leave unassigned (triage)</option>
                  {options.groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <footer className="space-y-2 border-t px-6 py-3">
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create ticket'}</Button>
            </div>
          </footer>
        </form>
      </SheetContent>
    </Sheet>
  );
}
