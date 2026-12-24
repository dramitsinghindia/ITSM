'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { escalationApi } from '@/lib/api';
import type { Ticket, TicketEscalation } from '@/lib/types';
import { cn } from '@/lib/utils';

const FINISHED = ['resolved', 'closed', 'cancelled'];

/** Who has been alerted, who has taken charge, and the buttons to escalate or acknowledge. Staff only. */
export function EscalationPanel({ ticket, onMoved }: { ticket: Ticket; onMoved: () => void }) {
  const [data, setData] = useState<TicketEscalation | null>(null);
  const [form, setForm] = useState<'escalate' | 'acknowledge' | null>(null);
  const [path, setPath] = useState<'expert' | 'management'>('expert');
  const [transfer, setTransfer] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => escalationApi.get(ticket.id), [ticket.id]);

  useEffect(() => {
    let cancelled = false;
    // Reloads whenever the ticket changes, which includes live updates about escalations.
    load()
      .then((d) => !cancelled && setData(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [load, ticket]);

  useEffect(() => {
    setForm(null);
    setText('');
    setTransfer(false);
    setError(null);
  }, [ticket.id]);

  async function run(action: () => Promise<TicketEscalation>, moved = false) {
    setBusy(true);
    setError(null);
    try {
      setData(await action());
      setForm(null);
      setText('');
      if (moved) onMoved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  }

  const current = data?.current ?? null;
  const active = current?.status === 'active';
  const finished = FINISHED.includes(ticket.status);
  const acknowledge = () => (current?.requireNote ? setForm('acknowledge') : void run(() => escalationApi.acknowledge(ticket.id)));

  return (
    <section aria-label="Escalation" className={cn('rounded-lg border p-3', active && 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/30')}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-semibold">
          <ArrowUpCircle className={cn('h-4 w-4', active ? 'text-red-600' : 'text-muted-foreground')} aria-hidden />
          {active ? `Escalated, level ${current.level}` : current ? 'Escalation acknowledged' : 'Escalation'}
        </h4>
        <div className="ml-auto flex gap-2">
          {active && !finished && (
            <Button size="sm" disabled={busy} onClick={acknowledge} className="gap-1.5">
              <CheckCircle2 className="h-4 w-4" aria-hidden /> I have this
            </Button>
          )}
          {!finished && form !== 'escalate' && (
            <Button size="sm" variant="outline" onClick={() => setForm('escalate')}>Escalate</Button>
          )}
        </div>
      </div>

      {current && (
        <p className="mt-1 text-xs text-muted-foreground">
          {active
            ? current.nextStepAt
              ? `Not acknowledged yet. The next people are alerted at ${new Date(current.nextStepAt).toLocaleString()}.`
              : 'Not acknowledged yet.'
            : `${current.acknowledgedBy ?? 'Someone'} has this since ${new Date(current.acknowledgedAt!).toLocaleString()}.`}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}

      {form === 'escalate' && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const move = path === 'expert' && transfer;
            void run(() => escalationApi.escalate(ticket.id, { path, reason: text.trim(), transfer: move }), move);
          }}
        >
          <fieldset className="space-y-1.5 text-sm">
            <legend className="sr-only">Who is needed</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="path" checked={path === 'expert'} onChange={() => setPath('expert')} />
              Expert help{data?.nextGroup ? ` from ${data.nextGroup}` : ''}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="path" checked={path === 'management'} onChange={() => setPath('management')} />
              Management attention
            </label>
          </fieldset>
          {path === 'expert' && data?.nextGroup && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={transfer} onChange={(e) => setTransfer(e.target.checked)} />
              Also hand the ticket over to {data.nextGroup}
            </label>
          )}
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} aria-label="Reason" placeholder="Why? What has been tried, and what do you need?" />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || text.trim().length < 5}>{busy ? 'Escalating…' : 'Escalate'}</Button>
          </div>
        </form>
      )}

      {form === 'acknowledge' && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => escalationApi.acknowledge(ticket.id, text.trim()));
          }}
        >
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} aria-label="Acknowledgement note" placeholder="What will you do next? (required)" />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>I have this</Button>
          </div>
        </form>
      )}

      {data && data.history.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">History ({data.history.length})</summary>
          <ol className="mt-2 space-y-2 border-l pl-3">
            {data.history.map((h) => (
              <li key={h.id}>
                <p className="font-medium">{h.summary}</p>
                {h.note && <p className="whitespace-pre-wrap">{h.note}</p>}
                <p className="text-muted-foreground">
                  {new Date(h.at).toLocaleString()} · {h.actor ?? 'Automatic'}
                  {h.recipients.length > 0 && ` · alerted ${h.recipients.join(', ')}`}
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
