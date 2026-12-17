'use client';

import { DndContext, DragEndEvent, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { Flame, Sparkles } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { COLUMNS, ColumnId, DROP_STATUS, TRANSITIONS, Ticket, TicketStatus, columnOf } from '@/lib/types';
import { SlaBadge } from './sla-badge';

const PRIORITY_CLASS: Record<Ticket['priority'], string> = {
  1: 'bg-red-600 text-white',
  2: 'bg-orange-500 text-white',
  3: 'bg-amber-400 text-amber-950',
  4: 'bg-sky-200 text-sky-950',
  5: 'bg-slate-200 text-slate-800',
};

export function PriorityPill({ priority }: { priority: Ticket['priority'] }) {
  return (
    <span className={cn('inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-[11px] font-semibold', PRIORITY_CLASS[priority])}>
      P{priority}
    </span>
  );
}

const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

function TicketCard({ ticket, onOpen }: { ticket: Ticket; onOpen: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: ticket.id, data: { ticket } });
  return (
    <article
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={() => onOpen(ticket.id)}
      onKeyDown={(e) => e.key === 'Enter' && onOpen(ticket.id)}
      style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined}
      className={cn(
        'cursor-grab rounded-lg border bg-card p-3 text-left shadow-sm outline-none transition-shadow',
        'hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring',
        ticket.isMajor && 'border-red-400 ring-1 ring-red-300',
        isDragging && 'z-50 cursor-grabbing opacity-90 shadow-lg',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <PriorityPill priority={ticket.priority} />
          <span className="font-mono text-xs text-muted-foreground">{ticket.number}</span>
        </div>
        <SlaBadge sla={ticket.sla} />
      </div>
      <p className="mt-2 line-clamp-2 text-sm font-medium leading-snug">{ticket.title}</p>
      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {ticket.isMajor && (
            <Badge variant="destructive" className="gap-1 px-1.5 text-[10px]">
              <Flame className="h-3 w-3" aria-hidden /> Major · {ticket.childCount}
            </Badge>
          )}
          {ticket.aiTriage && ticket.aiTriage.source !== 'none' && !ticket.aiTriage.applied && (
            <Badge variant="secondary" className="gap-1 px-1.5 text-[10px]">
              <Sparkles className="h-3 w-3" aria-hidden /> Suggestion
            </Badge>
          )}
          <span className="truncate text-xs text-muted-foreground">{ticket.assignmentGroup?.name ?? 'Unassigned'}</span>
        </div>
        {ticket.assignee && (
          <Avatar className="h-6 w-6" title={ticket.assignee.name}>
            <AvatarFallback className="text-[10px]">{initials(ticket.assignee.name)}</AvatarFallback>
          </Avatar>
        )}
      </div>
    </article>
  );
}

function Column({ id, title, tickets, onOpen }: { id: ColumnId; title: string; tickets: Ticket[]; onOpen: (id: string) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section
      ref={setNodeRef}
      aria-label={`${title}, ${tickets.length} tickets`}
      className={cn('flex min-h-0 w-72 shrink-0 flex-col rounded-xl bg-muted/50 transition-colors', isOver && 'bg-primary/10 ring-2 ring-primary/40')}
    >
      <header className="flex items-center justify-between px-3 py-2.5">
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="rounded-full bg-background px-2 py-0.5 text-xs tabular-nums text-muted-foreground">{tickets.length}</span>
      </header>
      <ScrollArea className="min-h-0 flex-1 px-2 pb-2">
        <div className="flex flex-col gap-2">
          {tickets.map((t) => (
            <TicketCard key={t.id} ticket={t} onOpen={onOpen} />
          ))}
          {tickets.length === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">Nothing here</p>}
        </div>
      </ScrollArea>
    </section>
  );
}

/** SLA-first ordering: breached and soonest-due on top, then priority. */
export function byUrgency(a: Ticket, b: Ticket): number {
  const due = (t: Ticket) => (t.sla?.dueAt ? Date.parse(t.sla.dueAt) : Number.POSITIVE_INFINITY);
  return due(a) - due(b) || a.priority - b.priority || Date.parse(a.createdAt) - Date.parse(b.createdAt);
}

export function TicketBoard({
  tickets,
  onOpen,
  onMove,
  onInvalidMove,
}: {
  tickets: Ticket[];
  onOpen: (id: string) => void;
  onMove: (ticket: Ticket, to: TicketStatus) => void;
  onInvalidMove: (ticket: Ticket, to: TicketStatus) => void;
}) {
  // A small drag threshold keeps a plain click opening the drawer. Dragging is pointer-only;
  // keyboard users press Enter on a card and change status with the buttons in the drawer.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  function handleDragEnd(event: DragEndEvent) {
    const ticket = event.active.data.current?.ticket as Ticket | undefined;
    const target = event.over?.id as ColumnId | undefined;
    if (!ticket || !target || columnOf(ticket.status) === target) return;
    const to = DROP_STATUS[target];
    if (TRANSITIONS[ticket.status].includes(to)) onMove(ticket, to);
    else onInvalidMove(ticket, to);
  }

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <div className="flex h-full min-h-0 gap-3 overflow-x-auto pb-2">
        {COLUMNS.map((col) => (
          <Column
            key={col.id}
            id={col.id}
            title={col.title}
            onOpen={onOpen}
            tickets={tickets.filter((t) => (col.statuses as readonly TicketStatus[]).includes(t.status)).sort(byUrgency)}
          />
        ))}
      </div>
    </DndContext>
  );
}
