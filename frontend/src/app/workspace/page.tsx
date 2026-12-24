'use client';

import { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { KanbanSquare, Keyboard, LayoutDashboard, List, LogOut, Plus, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TicketBoard } from '@/components/workspace/ticket-board';
import { TicketDrawer } from '@/components/workspace/ticket-drawer';
import { TicketList } from '@/components/workspace/ticket-list';
import { NewTicketSheet } from '@/components/workspace/new-ticket-sheet';
import { NotificationBell, NOTIFICATIONS_CHANGED } from '@/components/workspace/notification-bell';
import { slaTone } from '@/components/workspace/sla-badge';
import { ApiError, authApi, ticketsApi } from '@/lib/api';
import { useNow } from '@/lib/use-now';
import { useAuth } from '@/lib/auth-context';
import { STATUS_LABEL, Ticket, TicketStatus } from '@/lib/types';

type View = 'board' | 'list';
type QuickFilter = 'all' | 'high' | 'sla_risk' | 'triage';

const QUEUES = [
  { id: 'my-groups', label: "My groups' queue" },
  { id: 'mine', label: 'Assigned to me' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'major', label: 'Major incidents' },
];

export default function AgentWorkspacePage() {
  const router = useRouter();
  const { isLoading, isAuthenticated } = useAuth();

  // Redirect in an effect: navigating during render is not allowed.
  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.replace('/auth/login');
  }, [isLoading, isAuthenticated, router]);

  if (isLoading || !isAuthenticated) {
    return <div className="flex h-screen items-center justify-center">Loading session…</div>;
  }
  // Hooks live in a separate component so they always run in the same order.
  return <AgentWorkspace />;
}

function AgentWorkspace() {
  const { user, logout } = useAuth();
  const [view, setView] = useState<View>('board');
  const [queue, setQueue] = useState('my-groups');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const now = useNow();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTickets(await ticketsApi.listQueue(queue));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the queue');
    } finally {
      setLoading(false);
    }
  }, [queue]);

  useEffect(() => {
    void load();
  }, [load]);

  // Productivity shortcuts: '/' focus search, 'n' new ticket, 'r' refresh, '?' help, 'Esc' close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        setShowShortcuts(false);
        setSelectedId(null);
        return;
      }
      if (inInput) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setCreating(true);
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void load();
      } else if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [load]);

  // Live updates: the server signals "a ticket changed" / "you have a notification"
  // over SSE; the queue is then re-read through the API (debounced, so a burst
  // of events causes one reload).
  const [streamGeneration, setStreamGeneration] = useState(0);
  useEffect(() => {
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const stream = new EventSource(ticketsApi.streamUrl(queue));
    stream.addEventListener('ticket', () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => void load(), 800);
    });
    stream.addEventListener('notification', () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED)));
    stream.onerror = () => {
      // The browser retries transient drops itself. A closed stream usually means the
      // access token in its URL expired: refresh the session, then reconnect.
      if (stream.readyState !== EventSource.CLOSED) return;
      retryTimer = setTimeout(() => {
        authApi
          .me()
          .catch(() => undefined)
          .finally(() => setStreamGeneration((g) => g + 1));
      }, 5000);
    };
    return () => {
      stream.close();
      if (reloadTimer) clearTimeout(reloadTimer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [queue, load, streamGeneration]);

  /** Open a ticket from a notification, even if it is not in the current queue. */
  const openTicket = useCallback(async (ticketId: string) => {
    try {
      const ticket = await ticketsApi.get(ticketId);
      setTickets((current) => (current.some((t) => t.id === ticketId) ? current.map((t) => (t.id === ticketId ? ticket : t)) : [...current, ticket]));
      setSelectedId(ticketId);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not open the ticket');
    }
  }, []);

  // Support deep links like /workspace?ticket=<id> or /workspace?new=1
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tid = params.get('ticket');
    if (tid) void openTicket(tid);
    if (params.get('new') === '1') setCreating(true);
  }, [openTicket]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const replace = (next: Ticket) => setTickets((current) => current.map((t) => (t.id === next.id ? next : t)));

  /** Optimistic move with rollback. A 409 means someone else changed the ticket first. */
  const transition = useCallback(
    async (ticket: Ticket, to: TicketStatus) => {
      replace({ ...ticket, status: to });
      try {
        replace(await ticketsApi.transition(ticket.id, to, ticket.version));
      } catch (e) {
        replace(ticket);
        if (e instanceof ApiError && e.status === 409) {
          setNotice(`${ticket.number} was changed by someone else. The queue has been refreshed.`);
          void load();
        } else {
          setNotice(e instanceof Error ? e.message : `Could not move ${ticket.number}`);
        }
      }
    },
    [load],
  );

  const acceptTriage = useCallback(async (ticket: Ticket) => {
    try {
      replace(await ticketsApi.acceptTriage(ticket.id, ticket.version));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not apply the suggestion');
    }
  }, []);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (quickFilter === 'high' && t.priority > 2) return false;
      if (quickFilter === 'triage' && (!t.aiTriage || t.aiTriage.source === 'none' || t.aiTriage.applied)) return false;
      if (quickFilter === 'sla_risk') {
        if (!t.sla || now <= 0) return false;
        const tone = slaTone(t.sla, now);
        if (tone !== 'breached' && tone !== 'critical' && tone !== 'warn') return false;
      }
      if (!q) return true;
      return t.number.toLowerCase().includes(q) || t.title.toLowerCase().includes(q) || t.requester.name.toLowerCase().includes(q);
    });
  }, [tickets, search, quickFilter, now]);

  const counts = useMemo(() => {
    let breached = 0;
    let atRisk = 0;
    if (now > 0) {
      for (const t of visible) {
        if (!t.sla) continue;
        const tone = slaTone(t.sla, now);
        if (tone === 'breached') breached++;
        else if (tone === 'warn' || tone === 'critical') atRisk++;
      }
    }
    return { breached, atRisk };
  }, [visible, now]);

  // Show the new ticket even if it falls outside the current queue, and open it.
  const onCreated = useCallback(
    async (ticket: Ticket) => {
      setNotice(`${ticket.number} created`);
      await load();
      setTickets((current) => (current.some((t) => t.id === ticket.id) ? current : [...current, ticket]));
      setSelectedId(ticket.id);
    },
    [load],
  );

  const selected = tickets.find((t) => t.id === selectedId) ?? null;

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-dvh flex-col gap-3 p-4">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">Agent workspace</h1>
          <Link href="/dashboard" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition">
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden /> Dashboard
          </Link>
          {user?.roles.includes('tenant_admin') ? (
            <Link href="/admin" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden /> Admin
            </Link>
          ) : user?.roles.includes('change_manager') ? (
            <Link href="/admin/audit" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden /> Audit
            </Link>
          ) : null}
          <Select value={queue} onValueChange={setQueue}>
            <SelectTrigger className="w-48" aria-label="Queue"><SelectValue /></SelectTrigger>
            <SelectContent>
              {QUEUES.map((q) => (
                <SelectItem key={q.id} value={q.id}>{q.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input ref={searchInputRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter (/ to focus)…" className="w-64 pl-8" aria-label="Filter tickets" />
          </div>
          <div className="flex items-center gap-1">
            {([
              { id: 'all', label: 'All' },
              { id: 'high', label: 'P1/P2' },
              { id: 'sla_risk', label: 'SLA risk' },
              { id: 'triage', label: 'AI triage' },
            ] as const).map((chip) => (
              <button
                key={chip.id}
                onClick={() => setQuickFilter(chip.id)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                  quickFilter === chip.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {visible.length} open
            {counts.breached > 0 && <span className="ml-2 font-medium text-red-600">{counts.breached} breached</span>}
            {counts.atRisk > 0 && <span className="ml-2 font-medium text-amber-600">{counts.atRisk} at risk</span>}
          </p>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" onClick={() => setCreating(true)} className="gap-1.5" title="Shortcut: N">
              <Plus className="h-4 w-4" aria-hidden /> New ticket
            </Button>
            <Button variant="ghost" size="icon" onClick={() => setShowShortcuts((v) => !v)} aria-label="Keyboard shortcuts" title="Shortcuts (?)">
              <Keyboard className="h-4 w-4" aria-hidden />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => void load()} aria-label="Refresh queue" disabled={loading} title="Shortcut: R">
              <RefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden />
            </Button>
            <Tabs value={view} onValueChange={(v) => setView(v as View)}>
              <TabsList>
                <TabsTrigger value="board" className="gap-1.5"><KanbanSquare className="h-4 w-4" aria-hidden /> Board</TabsTrigger>
                <TabsTrigger value="list" className="gap-1.5"><List className="h-4 w-4" aria-hidden /> List</TabsTrigger>
              </TabsList>
            </Tabs>
            <NotificationBell onOpenTicket={(id) => void openTicket(id)} />
            <span className="hidden text-sm text-muted-foreground sm:inline">{user?.name}</span>
            <Button variant="ghost" size="icon" onClick={() => void logout()} aria-label="Sign out">
              <LogOut className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </header>

        {showShortcuts && (
          <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground flex flex-wrap items-center gap-4">
            <span className="font-semibold text-foreground">Shortcuts:</span>
            <span><kbd className="px-1.5 py-0.5 rounded border bg-background">/</kbd> Filter</span>
            <span><kbd className="px-1.5 py-0.5 rounded border bg-background">N</kbd> New ticket</span>
            <span><kbd className="px-1.5 py-0.5 rounded border bg-background">R</kbd> Refresh</span>
            <span><kbd className="px-1.5 py-0.5 rounded border bg-background">Esc</kbd> Close drawer</span>
          </div>
        )}

        {notice && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{notice}</p>}

        <main className="min-h-0 flex-1">
          {error ? (
            <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 text-sm">
              <p className="text-red-600">{error}</p>
              <Button variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          ) : loading && tickets.length === 0 ? (
            <p className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading queue…</p>
          ) : view === 'board' ? (
            <TicketBoard
              tickets={visible}
              onOpen={setSelectedId}
              onMove={transition}
              onInvalidMove={(t, to) => setNotice(`${t.number} cannot move from ${STATUS_LABEL[t.status]} to ${STATUS_LABEL[to]}.`)}
            />
          ) : (
            <TicketList tickets={visible} selectedId={selectedId} onOpen={setSelectedId} />
          )}
        </main>

        <NewTicketSheet open={creating} onOpenChange={setCreating} onCreated={(t) => void onCreated(t)} />
        <TicketDrawer ticket={selected} onClose={() => setSelectedId(null)} onTransition={transition} onAcceptTriage={acceptTriage} onChanged={() => void load()} staff={!!user?.roles.some((r) => r !== 'end_user')} />
      </div>
    </TooltipProvider>
  );
}
