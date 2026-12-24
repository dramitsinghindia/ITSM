'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, Flame, Lock, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ticketsApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Activity, STATUS_LABEL, TRANSITIONS, Ticket, TicketStatus } from '@/lib/types';
import { EscalationPanel } from './escalation-panel';
import { SlaBadge } from './sla-badge';
import { PriorityPill } from './ticket-board';

const QUICK_MACROS = [
  { label: 'Investigating', text: 'We have acknowledged this issue and are actively investigating.', internal: false },
  { label: 'Need details', text: 'Could you share the exact timestamp and any error message you observed?', internal: false },
  { label: 'Root cause note', text: 'Internal triage: correlated downstream dependency latency; verifying mitigation.', internal: true },
  { label: 'Resolved', text: 'Mitigation has been applied and service health is verified. Let us know if anything persists.', internal: false },
];

const WORKFLOW_STAGES: TicketStatus[] = ['new', 'assigned', 'in_progress', 'resolved', 'closed'];
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

export function TicketDrawer({
  ticket,
  onClose,
  onTransition,
  onAcceptTriage,
  onChanged,
  staff,
}: {
  ticket: Ticket | null;
  onClose: () => void;
  onTransition: (ticket: Ticket, to: TicketStatus) => void;
  onAcceptTriage: (ticket: Ticket) => void;
  /** The ticket was changed here in a way the queue should reload for. */
  onChanged: () => void;
  staff: boolean;
}) {
  const [activity, setActivity] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [internal, setInternal] = useState(true);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ticketId = ticket?.id ?? null;

  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;
    setLoading(true);
    setActivity([]);
    setDraft('');
    setError(null);
    ticketsApi
      .activity(ticketId)
      .then((rows) => !cancelled && setActivity(rows))
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ticketId]);

  async function send() {
    if (!ticket || !draft.trim()) return;
    setSending(true);
    setError(null);
    try {
      const entry = await ticketsApi.comment(ticket.id, draft.trim(), internal);
      setActivity((rows) => [entry, ...rows]);
      setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not post the comment');
    } finally {
      setSending(false);
    }
  }

  const triage = ticket?.aiTriage && ticket.aiTriage.source !== 'none' && !ticket.aiTriage.applied ? ticket.aiTriage : null;

  return (
    <Sheet open={ticket !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        {ticket && (
          <>
            <SheetHeader className="space-y-2 border-b px-6 py-4 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <PriorityPill priority={ticket.priority} />
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(ticket.number);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 font-mono text-sm text-muted-foreground hover:text-foreground"
                  title="Copy ticket number"
                >
                  {ticket.number}
                  {copied ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                </button>
                <Badge variant="outline">{STATUS_LABEL[ticket.status]}</Badge>
                {ticket.isMajor && (
                  <Badge variant="destructive" className="gap-1">
                    <Flame className="h-3 w-3" aria-hidden /> Major incident · {ticket.childCount} linked
                  </Badge>
                )}
                <SlaBadge sla={ticket.sla} className="ml-auto" />
              </div>
              <SheetTitle className="text-lg leading-snug">{ticket.title}</SheetTitle>
              <SheetDescription className="sr-only">Details and activity for {ticket.number}</SheetDescription>
              <div className="flex items-center gap-1 pt-1">
                {WORKFLOW_STAGES.map((st, idx) => {
                  const activeIdx = WORKFLOW_STAGES.indexOf(ticket.status);
                  const reached = activeIdx >= idx;
                  return (
                    <div key={st} className="flex-1 flex items-center gap-1">
                      <div
                        className={cn(
                          'h-1.5 flex-1 rounded-full transition-colors',
                          reached ? 'bg-primary' : 'bg-muted',
                        )}
                        title={STATUS_LABEL[st]}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {TRANSITIONS[ticket.status].map((to) => (
                  <Button key={to} size="sm" variant={to === 'resolved' ? 'default' : 'outline'} onClick={() => onTransition(ticket, to)}>
                    {STATUS_LABEL[to]}
                  </Button>
                ))}
              </div>
            </SheetHeader>

            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-5 px-6 py-4">
                {triage && (
                  <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 dark:border-violet-900 dark:bg-violet-950/40">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Sparkles className="h-4 w-4 text-violet-600" aria-hidden />
                      Suggested triage · {Math.round(triage.confidence * 100)}% confidence
                    </div>
                    <p className="mt-1 text-sm">
                      {triage.category && <>Category <strong>{triage.category.value}</strong></>}
                      {triage.category && triage.assignmentGroup && ', '}
                      {triage.assignmentGroup && <>assign to <strong>{triage.assignmentGroup.name}</strong></>}
                    </p>
                    {triage.evidence.length > 0 && (
                      <p className="mt-1 text-xs text-muted-foreground">Based on similar tickets: {triage.evidence.join(', ')}</p>
                    )}
                    <Button size="sm" className="mt-2" onClick={() => onAcceptTriage(ticket)}>Apply suggestion</Button>
                  </div>
                )}

                {staff && <EscalationPanel ticket={ticket} onMoved={onChanged} />}

                <dl className="grid grid-cols-2 gap-4">
                  <Field label="Requester">{ticket.requester.name}</Field>
                  <Field label="Assignee">{ticket.assignee?.name ?? 'Unassigned'}</Field>
                  <Field label="Assignment group">{ticket.assignmentGroup?.name ?? 'None'}</Field>
                  <Field label="Category">{ticket.category ?? 'Uncategorised'}</Field>
                  <Field label="Opened">{new Date(ticket.createdAt).toLocaleString()}</Field>
                  <Field label="Updated">{new Date(ticket.updatedAt).toLocaleString()}</Field>
                </dl>

                <Separator />
                <section>
                  <h4 className="text-sm font-semibold">Description</h4>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{ticket.description || 'No description provided.'}</p>
                </section>

                <Separator />
                <section>
                  <h4 className="text-sm font-semibold">Activity</h4>
                  {loading && <p className="mt-2 text-sm text-muted-foreground">Loading activity…</p>}
                  {!loading && activity.length === 0 && !error && <p className="mt-2 text-sm text-muted-foreground">No activity yet.</p>}
                  <ol className="mt-2 space-y-3">
                    {activity.map((a) => (
                      <li key={a.id} className={cn('rounded-lg border p-3 text-sm', a.kind === 'work_note' && 'border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30')}>
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1 font-medium text-foreground">
                            {a.kind === 'work_note' && <Lock className="h-3 w-3" aria-label="Internal note" />}
                            {a.author}
                          </span>
                          <time dateTime={a.at}>{new Date(a.at).toLocaleString()}</time>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap">{a.body}</p>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
            </ScrollArea>

            <footer className="space-y-2 border-t px-6 py-3">
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">Quick fill:</span>
                {QUICK_MACROS.map((m) => (
                  <button
                    key={m.label}
                    type="button"
                    onClick={() => {
                      setDraft(m.text);
                      setInternal(m.internal);
                    }}
                    className="rounded border bg-muted/40 px-2 py-0.5 text-[11px] hover:border-primary hover:text-primary transition"
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={internal ? 'Add a work note (not visible to the requester)' : 'Reply to the requester'}
                rows={3}
                className={cn(internal && 'border-amber-300 bg-amber-50/50 dark:bg-amber-950/20')}
              />
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={internal} onCheckedChange={setInternal} />
                  Internal work note
                </label>
                <Button size="sm" disabled={sending || !draft.trim()} onClick={send}>
                  {sending ? 'Posting…' : internal ? 'Add note' : 'Send reply'}
                </Button>
              </div>
            </footer>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
