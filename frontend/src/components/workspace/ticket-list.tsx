'use client';

import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Flame } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { STATUS_LABEL, Ticket } from '@/lib/types';
import { SlaBadge } from './sla-badge';
import { PriorityPill, byUrgency } from './ticket-board';

type SortKey = 'sla' | 'priority' | 'number' | 'updated';

const COMPARE: Record<SortKey, (a: Ticket, b: Ticket) => number> = {
  sla: byUrgency,
  priority: (a, b) => a.priority - b.priority || byUrgency(a, b),
  number: (a, b) => a.number.localeCompare(b.number),
  updated: (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
};

export function TicketList({ tickets, selectedId, onOpen }: { tickets: Ticket[]; selectedId: string | null; onOpen: (id: string) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'sla', desc: false });

  const rows = useMemo(() => {
    const sorted = [...tickets].sort(COMPARE[sort.key]);
    return sort.desc ? sorted.reverse() : sorted;
  }, [tickets, sort]);

  const header = (key: SortKey, label: string, className?: string) => (
    <TableHead className={className} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : false }))}
      >
        {label}
        {sort.key === key && (sort.desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden />)}
      </button>
    </TableHead>
  );

  return (
    <div className="h-full overflow-auto rounded-xl border">
      <Table>
        <TableHeader className="sticky top-0 z-10 bg-background">
          <TableRow>
            {header('priority', 'Pri', 'w-14')}
            {header('number', 'Number', 'w-32')}
            <TableHead>Title</TableHead>
            <TableHead className="w-40">Status</TableHead>
            <TableHead className="w-44">Group / assignee</TableHead>
            {header('sla', 'SLA', 'w-32')}
            {header('updated', 'Updated', 'w-36')}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((t) => (
            <TableRow
              key={t.id}
              tabIndex={0}
              data-state={t.id === selectedId ? 'selected' : undefined}
              className={cn('cursor-pointer', t.isMajor && 'bg-red-50/60 dark:bg-red-950/30')}
              onClick={() => onOpen(t.id)}
              onKeyDown={(e) => e.key === 'Enter' && onOpen(t.id)}
            >
              <TableCell><PriorityPill priority={t.priority} /></TableCell>
              <TableCell className="font-mono text-xs">{t.number}</TableCell>
              <TableCell className="max-w-0">
                <div className="flex items-center gap-2">
                  {t.isMajor && <Flame className="h-4 w-4 shrink-0 text-red-600" aria-label="Major incident" />}
                  <span className="truncate font-medium">{t.title}</span>
                </div>
              </TableCell>
              <TableCell><Badge variant="outline">{STATUS_LABEL[t.status]}</Badge></TableCell>
              <TableCell className="text-sm">
                <div className="truncate">{t.assignmentGroup?.name ?? 'Unassigned'}</div>
                <div className="truncate text-xs text-muted-foreground">{t.assignee?.name ?? 'No assignee'}</div>
              </TableCell>
              <TableCell><SlaBadge sla={t.sla} /></TableCell>
              <TableCell className="text-xs text-muted-foreground">{new Date(t.updatedAt).toLocaleString()}</TableCell>
            </TableRow>
          ))}
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={7} className="h-32 text-center text-sm text-muted-foreground">No tickets match this view.</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
