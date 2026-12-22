'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  Download,
  Flame,
  Inbox,
  KanbanSquare,
  Plus,
  RefreshCw,
  ShieldAlert,
  Ticket as TicketIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { slaTone } from '@/components/workspace/sla-badge';
import { ticketsApi } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useNow } from '@/lib/use-now';
import { STATUS_LABEL, Ticket } from '@/lib/types';

export default function DashboardPage() {
  const { user, isLoading, isAuthenticated } = useAuth();
  const router = useRouter();
  const now = useNow();

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [unassigned, setUnassigned] = useState<Ticket[]>([]);
  const [major, setMajor] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.replace('/auth/login');
  }, [isLoading, isAuthenticated, router]);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [all, un, mj] = await Promise.all([
        ticketsApi.listQueue('my-groups'),
        ticketsApi.listQueue('unassigned'),
        ticketsApi.listQueue('major'),
      ]);
      setTickets(all);
      setUnassigned(un);
      setMajor(mj);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load dashboard metrics');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (isAuthenticated && !isLoading) void loadAll();
  }, [isAuthenticated, isLoading]);

  const stats = useMemo(() => {
    let breached = 0;
    let atRisk = 0;
    const byPriority: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const t of tickets) {
      byPriority[t.priority] = (byPriority[t.priority] ?? 0) + 1;
      if (t.sla && now > 0) {
        const tone = slaTone(t.sla, now);
        if (tone === 'breached') breached++;
        else if (tone === 'warn' || tone === 'critical') atRisk++;
      }
    }
    const attention = tickets
      .filter((t) => {
        if (t.isMajor || t.priority <= 2) return true;
        if (t.sla && now > 0) {
          const tone = slaTone(t.sla, now);
          return tone === 'breached' || tone === 'critical' || tone === 'warn';
        }
        return false;
      })
      .slice(0, 6);
    return { breached, atRisk, byPriority, attention };
  }, [tickets, now]);

  const exportCsv = () => {
    const header = ['Number', 'Title', 'Status', 'Priority', 'Requester', 'Assignee', 'Updated'];
    const rows = tickets.map((t) => [
      t.number,
      `"${t.title.replace(/"/g, '""')}"`,
      t.status,
      `P${t.priority}`,
      `"${t.requester.name.replace(/"/g, '""')}"`,
      `"${(t.assignee?.name ?? 'Unassigned').replace(/"/g, '""')}"`,
      t.updatedAt,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `itsm-queue-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (isLoading || !isAuthenticated) {
    return <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">Loading session…</div>;
  }

  return (
    <div className="min-h-screen bg-muted/20 p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
              <Link href="/workspace" className="hover:text-primary inline-flex items-center gap-1">
                <KanbanSquare className="h-3.5 w-3.5" /> Agent Workspace
              </Link>
              <span>/</span>
              <span>Dashboard</span>
              {user?.roles.includes('tenant_admin') && (
                <>
                  <span>/</span>
                  <Link href="/admin" className="hover:text-primary inline-flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5" /> Admin Console
                  </Link>
                </>
              )}
              {!user?.roles.includes('tenant_admin') && user?.roles.includes('change_manager') && (
                <>
                  <span>/</span>
                  <Link href="/admin/audit" className="hover:text-primary inline-flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5" /> Audit
                  </Link>
                </>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Service Desk Overview</h1>
            <p className="text-sm text-muted-foreground">Live operational posture for {user?.name}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading} className="gap-1.5">
              <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={tickets.length === 0} className="gap-1.5">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
            <Button size="sm" onClick={() => router.push('/workspace?new=1')} className="gap-1.5">
              <Plus className="h-4 w-4" /> New Ticket
            </Button>
          </div>
        </header>

        {error && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="cursor-pointer hover:border-primary/50 transition" onClick={() => router.push('/workspace')}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Open Tickets</CardTitle>
              <TicketIcon className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '…' : tickets.length}</div>
              <p className="text-xs text-muted-foreground">My groups&apos; active queue</p>
            </CardContent>
          </Card>

          <Card className="cursor-pointer hover:border-red-300 transition" onClick={() => router.push('/workspace')}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">SLA Breached / At Risk</CardTitle>
              <AlertTriangle className={`h-4 w-4 ${stats.breached > 0 ? 'text-destructive' : 'text-amber-500'}`} />
            </CardHeader>
            <CardContent>
              <div className={`text-2xl font-bold ${stats.breached > 0 ? 'text-destructive' : ''}`}>
                {loading ? '…' : `${stats.breached} / ${stats.atRisk}`}
              </div>
              <p className="text-xs text-muted-foreground">Breached / approaching threshold</p>
            </CardContent>
          </Card>

          <Card className="cursor-pointer hover:border-primary/50 transition" onClick={() => router.push('/workspace')}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Unassigned</CardTitle>
              <Inbox className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '…' : unassigned.length}</div>
              <p className="text-xs text-muted-foreground">Waiting for triage & owner</p>
            </CardContent>
          </Card>

          <Card className="cursor-pointer hover:border-orange-300 transition" onClick={() => router.push('/workspace')}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium">Major Incidents</CardTitle>
              <Flame className={`h-4 w-4 ${major.length > 0 ? 'text-orange-500' : 'text-muted-foreground'}`} />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{loading ? '…' : major.length}</div>
              <p className="text-xs text-muted-foreground">Active high-impact incidents</p>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Needs Immediate Attention</CardTitle>
              <Link href="/workspace" className="text-xs text-primary hover:underline inline-flex items-center gap-1">
                View all in Workspace <ArrowRight className="h-3 w-3" />
              </Link>
            </CardHeader>
            <CardContent>
              {stats.attention.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">
                  No urgent, major, or SLA-at-risk tickets right now.
                </p>
              ) : (
                <div className="divide-y">
                  {stats.attention.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => router.push(`/workspace?ticket=${encodeURIComponent(t.id)}`)}
                      className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-muted/50 px-2 rounded transition"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-muted-foreground">{t.number}</span>
                          <Badge variant={t.priority <= 2 ? 'destructive' : 'outline'}>P{t.priority}</Badge>
                          <Badge variant="secondary">{STATUS_LABEL[t.status]}</Badge>
                          {t.isMajor && <Badge variant="destructive">Major</Badge>}
                        </div>
                        <div className="text-sm font-medium truncate mt-1">{t.title}</div>
                      </div>
                      <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Priority Mix</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {([1, 2, 3, 4] as const).map((p) => {
                const count = stats.byPriority[p] ?? 0;
                const pct = tickets.length > 0 ? Math.round((count / tickets.length) * 100) : 0;
                return (
                  <div key={p} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium">P{p} {p === 1 ? 'Critical' : p === 2 ? 'High' : p === 3 ? 'Medium' : 'Low'}</span>
                      <span className="text-muted-foreground">{count} ({pct}%)</span>
                    </div>
                    <div className="h-2 rounded-full bg-muted overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          p === 1 ? 'bg-red-500' : p === 2 ? 'bg-orange-500' : p === 3 ? 'bg-blue-500' : 'bg-slate-400'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
