'use client';

import { AlarmClock, CheckCircle2, PauseCircle, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useNow } from '@/lib/use-now';
import type { SlaView } from '@/lib/types';

export type SlaTone = 'ok' | 'warn' | 'critical' | 'breached' | 'paused' | 'met';

/** Compact duration: "3d 4h", "2h 05m", "4m 09s". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${pad(m)}m`;
  return `${m}m ${pad(s)}s`;
}

/**
 * The server sends the due instant and the 75% / 90% instants already computed
 * in business time, so the client only compares them with the wall clock. No
 * calendar logic is duplicated in the browser.
 */
export function slaTone(sla: SlaView, now: number): SlaTone {
  if (sla.state === 'met') return 'met';
  if (sla.state === 'paused') return 'paused';
  if (sla.breached || sla.state === 'breached') return 'breached';
  if (sla.dueAt && now >= Date.parse(sla.dueAt)) return 'breached';
  if (sla.warnAt[90] && now >= Date.parse(sla.warnAt[90])) return 'critical';
  if (sla.warnAt[75] && now >= Date.parse(sla.warnAt[75])) return 'warn';
  return 'ok';
}

const TONE_CLASS: Record<SlaTone, string> = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  critical: 'border-orange-400 bg-orange-100 text-orange-900 dark:border-orange-700 dark:bg-orange-950 dark:text-orange-200',
  breached: 'border-red-500 bg-red-600 text-white',
  paused: 'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200',
  met: 'border-transparent bg-transparent text-muted-foreground',
};

const TONE_LABEL: Record<SlaTone, string> = {
  ok: 'On track',
  warn: 'Over 75% of target used',
  critical: 'Over 90% of target used',
  breached: 'SLA breached',
  paused: 'Clock paused while pending',
  met: 'SLA met',
};

export function SlaBadge({ sla, className }: { sla: SlaView | null; className?: string }) {
  const now = useNow();
  if (!sla) return null;

  // `now` is 0 on the server and on first paint; render a stable placeholder to avoid a hydration mismatch.
  const ready = now > 0;
  const tone = ready ? slaTone(sla, now) : sla.state === 'paused' ? 'paused' : sla.state === 'met' ? 'met' : 'ok';
  const due = sla.dueAt ? Date.parse(sla.dueAt) : null;

  let text = '--';
  if (tone === 'met') text = 'Met';
  else if (tone === 'paused') text = `${formatDuration(sla.remainingMs)} left`;
  else if (ready && due !== null) text = now >= due ? `-${formatDuration(now - due)}` : formatDuration(due - now);
  else if (tone === 'breached') text = 'Breached';

  const Icon = tone === 'met' ? CheckCircle2 : tone === 'paused' ? PauseCircle : tone === 'breached' ? XCircle : AlarmClock;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className={cn('gap-1 font-mono text-xs tabular-nums', TONE_CLASS[tone], tone === 'critical' && 'animate-pulse', className)}
          aria-label={`${sla.metric} SLA: ${TONE_LABEL[tone]}, ${text}`}
        >
          <Icon className="h-3 w-3" aria-hidden />
          {text}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        <p className="font-medium capitalize">{sla.metric} SLA: {TONE_LABEL[tone]}</p>
        {due !== null && <p className="text-xs text-muted-foreground">Due {new Date(due).toLocaleString()}</p>}
        {tone === 'paused' && <p className="text-xs text-muted-foreground">Resumes when the ticket leaves Pending</p>}
      </TooltipContent>
    </Tooltip>
  );
}
