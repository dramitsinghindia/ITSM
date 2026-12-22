'use client';

import { useCallback, useEffect, useState } from 'react';
import { Archive, CheckCircle2, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { adminApi, aiAdminApi } from '@/lib/api';
import type { ArchiveManifest, AuditListResponse, ChainVerification } from '@/lib/types';

const LIMIT = 50;

export default function AdminAuditPage() {
  const [list, setList] = useState<AuditListResponse>({ items: [], total: 0, limit: LIMIT, offset: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);

  const [chain, setChain] = useState<ChainVerification | null>(null);
  const [chainBusy, setChainBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [batchSize, setBatchSize] = useState('500');
  const [manifests, setManifests] = useState<ArchiveManifest[]>([]);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(
    async (params: { action: string; entityType: string; q: string; offset: number }) => {
      setLoading(true);
      setError(null);
      try {
        setList(
          await adminApi.audit({
            action: params.action,
            entityType: params.entityType,
            q: params.q,
            limit: LIMIT,
            offset: params.offset,
          }),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load audit log');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load({ action, entityType, q, offset }), 250);
    return () => clearTimeout(timer);
  }, [action, entityType, q, offset, load]);

  async function verifyChain() {
    setChainBusy(true);
    setError(null);
    try {
      setChain(await aiAdminApi.verifyChain());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chain verification failed');
    } finally {
      setChainBusy(false);
    }
  }

  useEffect(() => {
    void verifyChain();
    // Run once on page open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function archiveNow() {
    setArchiveBusy(true);
    setError(null);
    setArchiveNotice(null);
    setVerifyResult(null);
    try {
      const size = Math.max(1, Math.min(5000, Number.parseInt(batchSize, 10) || 500));
      const result = await aiAdminApi.archive(size);
      setManifests(result);
      setArchiveNotice(
        result.length === 0
          ? 'No new audit entries to archive — the latest batch is already in WORM storage.'
          : `Archived ${result.length} batch(es), ${result.reduce((n, m) => n + m.entryCount, 0)} entries total.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Audit archival failed');
    } finally {
      setArchiveBusy(false);
    }
  }

  async function verifyLastManifest() {
    const manifest = manifests[manifests.length - 1];
    if (!manifest) return;
    setError(null);
    try {
      setVerifyResult(await aiAdminApi.verifyArchive(manifest));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Archive verification failed');
    }
  }

  const page = Math.floor(offset / LIMIT) + 1;
  const pages = Math.max(1, Math.ceil(list.total / LIMIT));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Audit &amp; Compliance</h1>
          <p className="text-sm text-muted-foreground">
            Hash-chained audit trail, tamper verification and WORM archival.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load({ action, entityType, q, offset })} disabled={loading} className="gap-1.5">
          <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
        </Button>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4" /> Chain integrity
            </CardTitle>
            <Button variant="outline" size="sm" onClick={() => void verifyChain()} disabled={chainBusy}>
              {chainBusy ? 'Verifying…' : 'Verify chain'}
            </Button>
          </CardHeader>
          <CardContent>
            {chain ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  {chain.ok ? (
                    <CheckCircle2 className="h-5 w-5 text-green-600" />
                  ) : (
                    <XCircle className="h-5 w-5 text-destructive" />
                  )}
                  <span className={`font-semibold ${chain.ok ? 'text-green-700' : 'text-destructive'}`}>
                    {chain.ok ? 'Audit chain verified' : 'Audit chain is broken'}
                  </span>
                </div>
                {chain.headHash && (
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">Head hash</div>
                    <div className="mt-1 break-all rounded-md bg-muted p-2 font-mono text-[11px]">{chain.headHash}</div>
                  </div>
                )}
                {!chain.ok && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
                    Broken at sequence {chain.brokenAt ?? 'unknown'}: {chain.reason ?? 'unknown reason'}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Verification has not run yet.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Archive className="h-4 w-4" /> WORM archival
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-32 space-y-1">
                <label htmlFor="batch-size" className="text-xs font-medium text-muted-foreground">
                  Batch size
                </label>
                <Input id="batch-size" type="number" min={1} max={5000} value={batchSize} onChange={(e) => setBatchSize(e.target.value)} />
              </div>
              <Button onClick={() => void archiveNow()} disabled={archiveBusy} className="gap-1.5">
                <Archive className="h-4 w-4" /> {archiveBusy ? 'Archiving…' : 'Archive new entries'}
              </Button>
              <Button variant="outline" onClick={() => void verifyLastManifest()} disabled={manifests.length === 0}>
                Verify last archive
              </Button>
            </div>
            {archiveNotice && <p className="text-xs text-muted-foreground">{archiveNotice}</p>}
            {manifests.length > 0 && (
              <div className="space-y-2">
                {manifests.map((manifest) => (
                  <div key={`${manifest.fromSeq}-${manifest.toSeq}`} className="rounded-lg border p-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">seq {manifest.fromSeq}–{manifest.toSeq}</Badge>
                      <span>{manifest.entryCount} entries</span>
                      <span className="text-muted-foreground">{new Date(manifest.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">
                      root {manifest.batchRoot}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {verifyResult && (
              <div
                className={`rounded-md border p-2 text-xs ${
                  verifyResult.ok ? 'border-green-300 bg-green-50 text-green-800' : 'border-destructive/40 bg-destructive/10 text-destructive'
                }`}
              >
                Archive verification: {verifyResult.ok ? 'passed' : `failed (${String(verifyResult.reason ?? 'unknown')})`}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="gap-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-4 w-4" /> Audit entries
            <span className="text-xs font-normal text-muted-foreground">({list.total} total)</span>
          </CardTitle>
          <div className="flex flex-wrap items-center gap-3">
            <Input
              value={q}
              onChange={(e) => {
                setOffset(0);
                setQ(e.target.value);
              }}
              placeholder="Search actor, entity, request id…"
              className="min-w-[220px] flex-1"
              aria-label="Search audit entries"
            />
            <select
              value={action}
              onChange={(e) => {
                setOffset(0);
                setAction(e.target.value);
              }}
              aria-label="Filter by action"
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">All actions</option>
              <option value="INSERT">INSERT</option>
              <option value="UPDATE">UPDATE</option>
              <option value="DELETE">DELETE</option>
            </select>
            <Input
              value={entityType}
              onChange={(e) => {
                setOffset(0);
                setEntityType(e.target.value);
              }}
              placeholder="Entity type (e.g. ticket)"
              className="w-48"
              aria-label="Filter by entity type"
            />
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Seq</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Changed fields</TableHead>
                <TableHead>Request</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.items.length === 0 && !loading ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                    No audit entries match these filters.
                  </TableCell>
                </TableRow>
              ) : (
                list.items.map((entry) => (
                  <TableRow key={`${entry.seq}-${entry.occurredAt}`}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {new Date(entry.occurredAt).toLocaleString()}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{entry.seq}</TableCell>
                    <TableCell className="text-xs">{entry.actorName}</TableCell>
                    <TableCell>
                      <Badge variant={entry.action === 'DELETE' ? 'destructive' : 'secondary'}>{entry.action}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="text-xs font-medium">{entry.entityType}</div>
                      <div className="max-w-[160px] truncate font-mono text-[10px] text-muted-foreground" title={entry.entityId}>
                        {entry.entityId}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate text-xs text-muted-foreground" title={entry.changedFields?.join(', ') ?? ''}>
                      {entry.changedFields?.join(', ') || '—'}
                    </TableCell>
                    <TableCell className="max-w-[120px] truncate font-mono text-[10px] text-muted-foreground" title={entry.requestId ?? ''}>
                      {entry.requestId ?? '—'}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Page {page} of {pages}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={offset + LIMIT >= list.total} onClick={() => setOffset(offset + LIMIT)}>
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
