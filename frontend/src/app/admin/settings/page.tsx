'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, BookOpen, Clock, Fingerprint, RefreshCw, Settings, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { aiAdminApi, catalogApi, slaApi, tenantsApi } from '@/lib/api';
import type { CatalogItemSummary, SlaPolicySummary, Tenant } from '@/lib/types';

export default function AdminSettingsPage() {
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [policies, setPolicies] = useState<SlaPolicySummary[]>([]);
  const [catalog, setCatalog] = useState<CatalogItemSummary[]>([]);
  const [spiffe, setSpiffe] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const entries: Array<[string, Promise<unknown>]> = [
      ['tenant', tenantsApi.list()],
      ['sla policies', slaApi.policies()],
      ['service catalog', catalogApi.list()],
      ['SPIFFE identity', aiAdminApi.spiffeIdentity()],
    ];
    const results = await Promise.allSettled(entries.map(([, p]) => p));
    const failed: string[] = [];
    results.forEach((result, index) => {
      const [name] = entries[index];
      if (result.status === 'rejected') {
        failed.push(name);
        return;
      }
      if (name === 'tenant') setTenant((result.value as Tenant[])[0] ?? null);
      else if (name === 'sla policies') setPolicies(result.value as SlaPolicySummary[]);
      else if (name === 'service catalog') setCatalog(result.value as CatalogItemSummary[]);
      else if (name === 'SPIFFE identity') setSpiffe(result.value as Record<string, unknown> | null);
    });
    setWarnings(failed);
    if (failed.length === entries.length) setError('Could not load settings. Check your permissions.');
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Settings &amp; Catalog</h1>
          <p className="text-sm text-muted-foreground">
            Read-only view of tenant configuration, SLA targets and the service catalog.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-1.5">
          <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
        </Button>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}
      {warnings.length > 0 && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Some sections could not be loaded: {warnings.join(', ')}.
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <Settings className="h-4 w-4" /> Tenant profile
            </CardTitle>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <Link href="/admin/tenants">
                Edit tenant <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {tenant ? (
              <dl className="grid gap-4 sm:grid-cols-3">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Name</dt>
                  <dd className="mt-1 text-sm font-medium">{tenant.name}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Slug</dt>
                  <dd className="mt-1">
                    <Badge variant="outline">{tenant.slug}</Badge>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Created</dt>
                  <dd className="mt-1 text-sm">{new Date(tenant.createdAt).toLocaleString()}</dd>
                </div>
                <div className="sm:col-span-3">
                  <dt className="text-xs font-medium text-muted-foreground">Tenant ID</dt>
                  <dd className="mt-1 font-mono text-xs">{tenant.id}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">No tenant profile available.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Fingerprint className="h-4 w-4" /> Workload identity
            </CardTitle>
          </CardHeader>
          <CardContent>
            {spiffe ? (
              <pre className="max-h-44 overflow-auto rounded-md bg-muted p-2 text-[11px]">
                {JSON.stringify(spiffe, null, 2)}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">
                SPIFFE identity is not configured for this deployment. Set the SPIFFE environment variables to enable mTLS workload identity.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Clock className="h-4 w-4" /> SLA policies
            <span className="text-xs font-normal text-muted-foreground">({policies.length} active)</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Metric</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Warning thresholds</TableHead>
                <TableHead>Calendar</TableHead>
                <TableHead>Policy ID</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {policies.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                    No active SLA policies configured for this tenant.
                  </TableCell>
                </TableRow>
              ) : (
                policies.map((policy) => (
                  <TableRow key={policy.id}>
                    <TableCell>
                      <Badge variant="secondary">{policy.metric}</Badge>
                    </TableCell>
                    <TableCell className="font-medium">{policy.targetMinutes} min</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {policy.warnThresholds?.length
                        ? policy.warnThresholds.map((t) => `${Math.round(t * 100)}%`).join(', ')
                        : '—'}
                    </TableCell>
                    <TableCell className="font-mono text-[10px] text-muted-foreground">{policy.calendarId}</TableCell>
                    <TableCell className="font-mono text-[10px] text-muted-foreground">{policy.id}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <BookOpen className="h-4 w-4" /> Service catalog
            <span className="text-xs font-normal text-muted-foreground">
              ({catalog.length} items, {catalog.filter((c) => c.active).length} active)
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Fulfillment group</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {catalog.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                    No catalog items defined for this tenant.
                  </TableCell>
                </TableRow>
              ) : (
                catalog.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <div className="font-medium">{item.name}</div>
                      <div className="max-w-md truncate text-xs text-muted-foreground" title={item.description}>
                        {item.description}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-[10px] text-muted-foreground">{item.categoryId ?? '—'}</TableCell>
                    <TableCell className="font-mono text-[10px] text-muted-foreground">
                      {item.fulfillmentGroupId ?? '—'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={item.active ? 'secondary' : 'outline'}>
                        {item.active ? 'Active' : 'Inactive'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4" /> Configuration guidance
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            SLA policies, catalog items and automation rules are provisioned through migrations or seed data in this release.
            Use the API or database migrations to change them; this console provides a read view so operators can verify what is active.
          </p>
          <p>
            Secrets belong in <Link href="/admin/operations" className="text-primary hover:underline">Operations → Secrets</Link>,
            not in tenant settings JSON.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
