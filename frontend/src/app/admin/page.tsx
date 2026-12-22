'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  RefreshCw,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { adminApi, aiAdminApi, catalogApi, healthApi, slaApi, tenantsApi } from '@/lib/api';
import type {
  AdminUser,
  AuditListResponse,
  CatalogItemSummary,
  ChainVerification,
  DrillDefinition,
  DrillExecution,
  OutboxStats,
  SlaPolicySummary,
  Tenant,
} from '@/lib/types';

interface OverviewData {
  health: Record<string, unknown> | null;
  users: AdminUser[];
  tenant: Tenant | null;
  policies: SlaPolicySummary[];
  catalog: CatalogItemSummary[];
  outbox: OutboxStats | null;
  drills: DrillDefinition[];
  executions: DrillExecution[];
  audit: AuditListResponse | null;
  chain: ChainVerification | null;
  spiffe: Record<string, unknown> | null;
}

const EMPTY: OverviewData = {
  health: null,
  users: [],
  tenant: null,
  policies: [],
  catalog: [],
  outbox: null,
  drills: [],
  executions: [],
  audit: null,
  chain: null,
  spiffe: null,
};

export default function AdminOverviewPage() {
  const [data, setData] = useState<OverviewData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [warnings, setWarnings] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const entries: Array<[string, Promise<unknown>]> = [
      ['health', healthApi.get()],
      ['users', adminApi.users({ limit: 500 })],
      ['tenant', tenantsApi.list()],
      ['policies', slaApi.policies()],
      ['catalog', catalogApi.list()],
      ['outbox', adminApi.outboxStats()],
      ['drills', aiAdminApi.listDrills()],
      ['executions', aiAdminApi.listExecutions()],
      ['audit', adminApi.audit({ limit: 6 })],
      ['chain', aiAdminApi.verifyChain()],
      ['spiffe', aiAdminApi.spiffeIdentity()],
    ];
    const results = await Promise.allSettled(entries.map(([, p]) => p));
    const map: Record<string, unknown> = {};
    const failed: string[] = [];
    results.forEach((result, index) => {
      const [name] = entries[index];
      if (result.status === 'fulfilled') map[name] = result.value;
      else failed.push(name);
    });
    const tenantList = (map.tenant as Tenant[] | undefined) ?? [];
    setData({
      health: (map.health as Record<string, unknown> | undefined) ?? null,
      users: (map.users as AdminUser[] | undefined) ?? [],
      tenant: tenantList[0] ?? null,
      policies: (map.policies as SlaPolicySummary[] | undefined) ?? [],
      catalog: (map.catalog as CatalogItemSummary[] | undefined) ?? [],
      outbox: (map.outbox as OutboxStats | undefined) ?? null,
      drills: (map.drills as DrillDefinition[] | undefined) ?? [],
      executions: (map.executions as DrillExecution[] | undefined) ?? [],
      audit: (map.audit as AuditListResponse | undefined) ?? null,
      chain: (map.chain as ChainVerification | undefined) ?? null,
      spiffe: (map.spiffe as Record<string, unknown> | undefined) ?? null,
    });
    setWarnings(failed);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const healthStatus = String(data.health?.status ?? 'unknown');
  const healthy = healthStatus === 'ok';
  const details = (data.health?.details ?? {}) as Record<string, { status?: string }>;
  const lastExecution = data.executions[0] ?? null;
  const passedExecutions = data.executions.filter((e) => e.status === 'completed' && e.passed).length;
  const failedExecutions = data.executions.filter((e) => e.status === 'failed').length;
  const runningExecutions = data.executions.filter((e) => e.status === 'running').length;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Operations overview</h1>
          <p className="text-sm text-muted-foreground">
            {data.tenant ? `${data.tenant.name} · ${data.tenant.slug}` : 'Tenant administration and platform health'}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-1.5">
          <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
        </Button>
      </header>

      {warnings.length > 0 && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Some panels could not be loaded: {warnings.join(', ')}. Check the backend logs or your permissions.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Platform health</CardTitle>
            {healthy ? (
              <CheckCircle2 className="h-4 w-4 text-green-600" />
            ) : (
              <XCircle className="h-4 w-4 text-destructive" />
            )}
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold capitalize">{healthStatus}</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Object.entries(details).map(([name, value]) => (
                <Badge key={name} variant={value?.status === 'up' ? 'secondary' : 'destructive'}>
                  {name}: {value?.status ?? 'unknown'}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Audit chain</CardTitle>
            <ShieldCheck className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-bold ${data.chain?.ok ? 'text-green-600' : 'text-destructive'}`}>
              {data.chain?.ok ? 'Verified' : data.chain ? 'Broken' : 'Unknown'}
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground" title={data.chain?.headHash ?? ''}>
              Head: {data.chain?.headHash ? data.chain.headHash.slice(0, 16) + '…' : '—'}
            </p>
            <Link href="/admin/audit" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              Open audit <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Event outbox</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{data.outbox?.pending ?? 0} pending</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.outbox?.dead ?? 0} dead-letter · {data.outbox?.published ?? 0} published
            </p>
            <Link href="/admin/operations" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              Inspect outbox <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">DR drills</CardTitle>
            <Database className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {passedExecutions} passed
              {failedExecutions > 0 && <span className="ml-2 text-base text-destructive">{failedExecutions} failed</span>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {runningExecutions} running · {data.drills.length} definitions
            </p>
            <Link href="/admin/operations" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              Run a drill <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Users</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{data.users.length}</div>
            <p className="text-xs text-muted-foreground">{data.users.filter((u) => u.active).length} active accounts</p>
            <Link href="/admin/users" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              View users <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">SLA policies</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{data.policies.length}</div>
            <p className="text-xs text-muted-foreground">Active response &amp; resolution targets</p>
            <Link href="/admin/settings" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              View policies <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Service catalog</CardTitle>
            <Building2 className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{data.catalog.length}</div>
            <p className="text-xs text-muted-foreground">
              {data.catalog.filter((c) => c.active).length} active catalog items
            </p>
            <Link href="/admin/settings" className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">
              View catalog <ArrowRight className="h-3 w-3" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Last DR drill</CardTitle>
            <AlertTriangle className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-lg font-bold capitalize">{lastExecution ? lastExecution.status : 'None yet'}</div>
            <p className="text-xs text-muted-foreground">
              {lastExecution
                ? `${lastExecution.definitionId} · ${new Date(lastExecution.startedAt).toLocaleString()}`
                : 'Run a staging drill to verify recovery'}
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Recent audit activity</CardTitle>
            <Link href="/admin/audit" className="text-xs text-primary hover:underline">
              View all ({data.audit?.total ?? 0})
            </Link>
          </CardHeader>
          <CardContent>
            {!data.audit?.items.length ? (
              <p className="text-sm text-muted-foreground">No audit entries yet.</p>
            ) : (
              <div className="space-y-2">
                {data.audit.items.map((entry) => (
                  <div key={`${entry.seq}-${entry.occurredAt}`} className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={entry.action === 'DELETE' ? 'destructive' : 'secondary'}>{entry.action}</Badge>
                        <span className="font-medium">{entry.entityType}</span>
                        <span className="truncate text-xs text-muted-foreground">{entry.entityId}</span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {entry.actorName}
                        {entry.changedFields?.length ? ` · ${entry.changedFields.join(', ')}` : ''}
                      </div>
                    </div>
                    <span className="whitespace-nowrap text-xs text-muted-foreground">
                      {new Date(entry.occurredAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Quick actions</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Link href="/admin/audit" className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                Verify audit chain <ShieldCheck className="h-4 w-4 text-muted-foreground" />
              </Link>
              <Link href="/admin/operations" className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                Run policy evaluation <Activity className="h-4 w-4 text-muted-foreground" />
              </Link>
              <Link href="/admin/operations" className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                Manage secrets <ShieldCheck className="h-4 w-4 text-muted-foreground" />
              </Link>
              <Link href="/admin/settings" className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                Review SLA &amp; catalog <Building2 className="h-4 w-4 text-muted-foreground" />
              </Link>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Workload identity</CardTitle>
            </CardHeader>
            <CardContent>
              {data.spiffe ? (
                <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-[11px]">
                  {JSON.stringify(data.spiffe, null, 2)}
                </pre>
              ) : (
                <p className="text-xs text-muted-foreground">
                  SPIFFE identity is not configured for this deployment.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
