'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Play,
  RefreshCw,
  RotateCw,
  Scale,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { adminApi, aiAdminApi } from '@/lib/api';
import type { DrillDefinition, DrillExecution, OutboxDeadEvent, OutboxStats, PolicyDecision } from '@/lib/types';

const SECRET_BACKENDS = ['memory', 'vault', 'kms'] as const;

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text || '{}');
  } catch {
    throw new Error(`${label} must be valid JSON`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export default function AdminOperationsPage() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // ---- Outbox ----
  const [outboxStats, setOutboxStats] = useState<OutboxStats | null>(null);
  const [deadEvents, setDeadEvents] = useState<OutboxDeadEvent[]>([]);
  const [outboxBusy, setOutboxBusy] = useState(false);

  const loadOutbox = useCallback(async () => {
    setOutboxBusy(true);
    try {
      const [stats, dead] = await Promise.all([adminApi.outboxStats(), adminApi.outboxDead()]);
      setOutboxStats(stats);
      setDeadEvents(dead);
    } catch (e) {
      setError(errorText(e, 'Failed to load outbox'));
    } finally {
      setOutboxBusy(false);
    }
  }, []);

  async function retryEvent(id: string) {
    setError(null);
    setNotice(null);
    try {
      await adminApi.retryOutbox(id);
      setNotice('Event re-queued for delivery.');
      await loadOutbox();
    } catch (e) {
      setError(errorText(e, 'Retry failed'));
    }
  }

  // ---- Secrets ----
  const [backend, setBackend] = useState<(typeof SECRET_BACKENDS)[number]>('memory');
  const [secretPrefix, setSecretPrefix] = useState('');
  const [secrets, setSecrets] = useState<string[]>([]);
  const [secretsBusy, setSecretsBusy] = useState(false);
  const [newSecretPath, setNewSecretPath] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');
  const [rotateGenerator, setRotateGenerator] = useState<'hex' | 'uuid' | 'base64' | 'timestamp'>('hex');
  const [revealed, setRevealed] = useState<Record<string, string>>({});

  const loadSecrets = useCallback(
    async (prefix: string, store: string) => {
      setSecretsBusy(true);
      setError(null);
      try {
        setSecrets(await aiAdminApi.listSecrets(prefix, store));
      } catch (e) {
        setError(errorText(e, 'Failed to load secrets'));
      } finally {
        setSecretsBusy(false);
      }
    },
    [],
  );

  async function saveSecret(e: React.FormEvent) {
    e.preventDefault();
    if (!newSecretPath.trim() || !newSecretValue) return;
    setError(null);
    setNotice(null);
    try {
      await aiAdminApi.setSecret(newSecretPath.trim(), newSecretValue, backend);
      setNotice(`Secret "${newSecretPath.trim()}" saved.`);
      setNewSecretPath('');
      setNewSecretValue('');
      await loadSecrets(secretPrefix, backend);
    } catch (err) {
      setError(errorText(err, 'Failed to save secret'));
    }
  }

  async function rotateSecret(path: string) {
    setError(null);
    setNotice(null);
    try {
      const meta = await aiAdminApi.rotateSecret(path, rotateGenerator, backend);
      setNotice(`Secret "${path}" rotated to version ${meta.version}.`);
      await loadSecrets(secretPrefix, backend);
    } catch (e) {
      setError(errorText(e, 'Rotation failed'));
    }
  }

  async function revealSecret(path: string) {
    setError(null);
    try {
      const result = await aiAdminApi.getSecret(path, backend);
      setRevealed((prev) => ({ ...prev, [path]: result.value }));
    } catch (e) {
      setError(errorText(e, 'Failed to read secret'));
    }
  }

  async function deleteSecret(path: string) {
    if (!window.confirm(`Delete secret "${path}" from the ${backend} backend?`)) return;
    setError(null);
    setNotice(null);
    try {
      await aiAdminApi.deleteSecret(path, backend);
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      setNotice(`Secret "${path}" deleted.`);
      await loadSecrets(secretPrefix, backend);
    } catch (e) {
      setError(errorText(e, 'Failed to delete secret'));
    }
  }

  async function runRotationCheck() {
    setError(null);
    setNotice(null);
    try {
      const result = await aiAdminApi.rotationCheck(backend);
      const errorCount = Object.keys(result.errors ?? {}).length;
      setNotice(
        `Rotation check finished: ${result.rotated?.length ?? 0} rotated, ${errorCount} error(s).`,
      );
      await loadSecrets(secretPrefix, backend);
    } catch (e) {
      setError(errorText(e, 'Rotation check failed'));
    }
  }

  // ---- Policy ----
  const [authAction, setAuthAction] = useState('ticket:read');
  const [authResource, setAuthResource] = useState('{\n  "type": "ticket"\n}');
  const [authDecision, setAuthDecision] = useState<PolicyDecision | null>(null);
  const [evalPolicy, setEvalPolicy] = useState(
    '{\n  "all": [\n    { "field": "actor.roles", "op": "contains", "value": "tenant_admin" }\n  ]\n}',
  );
  const [evalLanguage, setEvalLanguage] = useState<'json' | 'rego' | 'cedar'>('json');
  const [evalAction, setEvalAction] = useState('ticket:create');
  const [evalDecision, setEvalDecision] = useState<PolicyDecision | null>(null);
  const [ruleTrigger, setRuleTrigger] = useState('ticket.created');
  const [ruleAction, setRuleAction] = useState('ticket:create');
  const [ruleResults, setRuleResults] = useState<
    Array<{ ruleId: string; ruleName: string; decision: PolicyDecision }> | null
  >(null);
  const [policyBusy, setPolicyBusy] = useState(false);

  async function runAuthorize(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPolicyBusy(true);
    try {
      setAuthDecision(
        await aiAdminApi.authorize({
          action: authAction.trim(),
          resource: parseJsonObject(authResource, 'Resource'),
        }),
      );
    } catch (err) {
      setError(errorText(err, 'Authorization evaluation failed'));
    } finally {
      setPolicyBusy(false);
    }
  }

  async function runEvaluate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPolicyBusy(true);
    try {
      let policy: string | Record<string, unknown>;
      if (evalLanguage === 'json') {
        policy = parseJsonObject(evalPolicy, 'Policy');
      } else {
        policy = evalPolicy;
      }
      setEvalDecision(
        await aiAdminApi.evaluatePolicy({
          policy,
          language: evalLanguage,
          action: evalAction.trim(),
          resource: {},
        }),
      );
    } catch (err) {
      setError(errorText(err, 'Policy evaluation failed'));
    } finally {
      setPolicyBusy(false);
    }
  }

  async function runRules(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPolicyBusy(true);
    try {
      setRuleResults(
        await aiAdminApi.evaluateRules({
          triggerEvent: ruleTrigger.trim(),
          action: ruleAction.trim(),
          resource: {},
        }),
      );
    } catch (err) {
      setError(errorText(err, 'Rule evaluation failed'));
    } finally {
      setPolicyBusy(false);
    }
  }

  // ---- DR drills ----
  const [drills, setDrills] = useState<DrillDefinition[]>([]);
  const [executions, setExecutions] = useState<DrillExecution[]>([]);
  const [drillEnv, setDrillEnv] = useState('staging');
  const [confirmProd, setConfirmProd] = useState(false);
  const [drillsBusy, setDrillsBusy] = useState(false);
  const [selectedExecution, setSelectedExecution] = useState<DrillExecution | null>(null);

  const loadDrills = useCallback(async () => {
    setDrillsBusy(true);
    try {
      const [defs, execs] = await Promise.all([aiAdminApi.listDrills(), aiAdminApi.listExecutions()]);
      setDrills(defs);
      setExecutions(execs);
    } catch (e) {
      setError(errorText(e, 'Failed to load DR drills'));
    } finally {
      setDrillsBusy(false);
    }
  }, []);

  async function executeDrill(id: string) {
    setError(null);
    setNotice(null);
    try {
      const execution = await aiAdminApi.executeDrill(id, drillEnv.trim() || 'staging', confirmProd);
      setNotice(`Drill "${id}" started (${execution.id}).`);
      setSelectedExecution(execution);
      await loadDrills();
    } catch (e) {
      setError(errorText(e, 'Drill execution failed'));
    }
  }

  async function cancelExecution(id: string) {
    setError(null);
    setNotice(null);
    try {
      await aiAdminApi.cancelExecution(id);
      setNotice(`Drill execution ${id} cancelled.`);
      await loadDrills();
    } catch (e) {
      setError(errorText(e, 'Cancel failed'));
    }
  }

  async function inspectExecution(id: string) {
    setError(null);
    try {
      setSelectedExecution(await aiAdminApi.getExecution(id));
    } catch (e) {
      setError(errorText(e, 'Failed to load execution'));
    }
  }

  useEffect(() => {
    void loadOutbox();
    void loadSecrets('', 'memory');
    void loadDrills();
  }, [loadOutbox, loadSecrets, loadDrills]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Operations</h1>
        <p className="text-sm text-muted-foreground">
          Event outbox, tenant secrets, policy evaluation and disaster-recovery drills.
        </p>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800">
          {notice}
        </div>
      )}

      <Tabs defaultValue="outbox">
        <TabsList className="flex-wrap">
          <TabsTrigger value="outbox" className="gap-1.5">
            <Activity className="h-3.5 w-3.5" /> Outbox
          </TabsTrigger>
          <TabsTrigger value="secrets" className="gap-1.5">
            <KeyRound className="h-3.5 w-3.5" /> Secrets
          </TabsTrigger>
          <TabsTrigger value="policy" className="gap-1.5">
            <Scale className="h-3.5 w-3.5" /> Policy
          </TabsTrigger>
          <TabsTrigger value="drills" className="gap-1.5">
            <Database className="h-3.5 w-3.5" /> DR Drills
          </TabsTrigger>
        </TabsList>

        {/* ------------------------------ Outbox ------------------------------ */}
        <TabsContent value="outbox" className="space-y-4">
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={() => void loadOutbox()} disabled={outboxBusy} className="gap-1.5">
              <RefreshCw className={outboxBusy ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Pending</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{outboxStats?.pending ?? 0}</div>
                {outboxStats?.oldest_pending && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Oldest: {new Date(outboxStats.oldest_pending).toLocaleString()}
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Dead-letter</CardTitle>
              </CardHeader>
              <CardContent>
                <div className={`text-2xl font-bold ${(outboxStats?.dead ?? 0) > 0 ? 'text-destructive' : ''}`}>
                  {outboxStats?.dead ?? 0}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Published</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{outboxStats?.published ?? 0}</div>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <AlertTriangle className="h-4 w-4" /> Dead-letter events
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Event</TableHead>
                    <TableHead>Entity</TableHead>
                    <TableHead>Attempts</TableHead>
                    <TableHead>Last error</TableHead>
                    <TableHead>Parked</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deadEvents.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                        No dead-letter events. Outbox delivery is healthy.
                      </TableCell>
                    </TableRow>
                  ) : (
                    deadEvents.map((event) => (
                      <TableRow key={event.id}>
                        <TableCell>
                          <div className="font-medium">{event.event_type}</div>
                          <div className="font-mono text-[10px] text-muted-foreground">{event.id}</div>
                        </TableCell>
                        <TableCell className="text-xs">
                          {event.entity_type}
                          <div className="max-w-[140px] truncate font-mono text-[10px] text-muted-foreground" title={event.entity_id}>
                            {event.entity_id}
                          </div>
                        </TableCell>
                        <TableCell>{event.attempts}</TableCell>
                        <TableCell className="max-w-[240px] truncate text-xs text-destructive" title={event.last_error ?? ''}>
                          {event.last_error ?? '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {event.dead_at ? new Date(event.dead_at).toLocaleString() : '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="outline" size="sm" onClick={() => void retryEvent(event.id)}>
                            Retry
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ Secrets ------------------------------ */}
        <TabsContent value="secrets" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <KeyRound className="h-4 w-4" /> Tenant secrets
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="secret-backend">Backend</Label>
                  <select
                    id="secret-backend"
                    value={backend}
                    onChange={(e) => {
                      const next = e.target.value as (typeof SECRET_BACKENDS)[number];
                      setBackend(next);
                      setRevealed({});
                      void loadSecrets(secretPrefix, next);
                    }}
                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                  >
                    {SECRET_BACKENDS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-[200px] flex-1 space-y-1.5">
                  <Label htmlFor="secret-prefix">Prefix filter</Label>
                  <Input
                    id="secret-prefix"
                    value={secretPrefix}
                    onChange={(e) => setSecretPrefix(e.target.value)}
                    placeholder="e.g. integrations/"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rotate-generator">Rotation generator</Label>
                  <select
                    id="rotate-generator"
                    value={rotateGenerator}
                    onChange={(e) => setRotateGenerator(e.target.value as typeof rotateGenerator)}
                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="hex">hex</option>
                    <option value="uuid">uuid</option>
                    <option value="base64">base64</option>
                    <option value="timestamp">timestamp</option>
                  </select>
                </div>
                <Button variant="outline" onClick={() => void loadSecrets(secretPrefix, backend)} disabled={secretsBusy} className="gap-1.5">
                  <RefreshCw className={secretsBusy ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
                </Button>
                <Button variant="outline" onClick={() => void runRotationCheck()} className="gap-1.5">
                  <RotateCw className="h-3.5 w-3.5" /> Rotation check
                </Button>
              </div>

              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Path</TableHead>
                    <TableHead>Value</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {secrets.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="py-6 text-center text-sm text-muted-foreground">
                        {secretsBusy ? 'Loading…' : 'No secrets stored in this backend for your tenant.'}
                      </TableCell>
                    </TableRow>
                  ) : (
                    secrets.map((path) => (
                      <TableRow key={path}>
                        <TableCell className="font-mono text-xs">{path}</TableCell>
                        <TableCell className="max-w-[280px]">
                          {revealed[path] ? (
                            <code className="block truncate rounded bg-muted px-1.5 py-0.5 text-[11px]" title={revealed[path]}>
                              {revealed[path]}
                            </code>
                          ) : (
                            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void revealSecret(path)}>
                              Reveal
                            </Button>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex gap-1">
                            <Button variant="outline" size="sm" onClick={() => void rotateSecret(path)} className="gap-1">
                              <RotateCw className="h-3 w-3" /> Rotate
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => void deleteSecret(path)} className="gap-1 text-destructive">
                              <Trash2 className="h-3 w-3" /> Delete
                            </Button>
                          </div>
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
              <CardTitle className="text-base">Add or update a secret</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={saveSecret} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="new-secret-path">Path</Label>
                  <Input
                    id="new-secret-path"
                    value={newSecretPath}
                    onChange={(e) => setNewSecretPath(e.target.value)}
                    placeholder="integrations/email-api-key"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-secret-value">Value</Label>
                  <Input
                    id="new-secret-value"
                    type="password"
                    value={newSecretValue}
                    onChange={(e) => setNewSecretValue(e.target.value)}
                    placeholder="Secret value"
                    autoComplete="new-password"
                    required
                  />
                </div>
                <Button type="submit" className="gap-1.5">
                  <ShieldCheck className="h-4 w-4" /> Save secret
                </Button>
              </form>
              <p className="mt-3 text-xs text-muted-foreground">
                Secrets are stored under your tenant prefix and are never returned in list responses.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ Policy ------------------------------ */}
        <TabsContent value="policy" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Scale className="h-4 w-4" /> Authorize a request
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={runAuthorize} className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="auth-action">Action</Label>
                    <Input id="auth-action" value={authAction} onChange={(e) => setAuthAction(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="auth-resource">Resource (JSON)</Label>
                    <textarea
                      id="auth-resource"
                      value={authResource}
                      onChange={(e) => setAuthResource(e.target.value)}
                      rows={4}
                      spellCheck={false}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <Button type="submit" disabled={policyBusy}>
                    Evaluate authorization
                  </Button>
                </form>
                {authDecision && <DecisionCard decision={authDecision} />}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Evaluate a policy</CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={runEvaluate} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="eval-language">Language</Label>
                      <select
                        id="eval-language"
                        value={evalLanguage}
                        onChange={(e) => setEvalLanguage(e.target.value as typeof evalLanguage)}
                        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                      >
                        <option value="json">json</option>
                        <option value="rego">rego</option>
                        <option value="cedar">cedar</option>
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="eval-action">Action</Label>
                      <Input id="eval-action" value={evalAction} onChange={(e) => setEvalAction(e.target.value)} required />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="eval-policy">Policy</Label>
                    <textarea
                      id="eval-policy"
                      value={evalPolicy}
                      onChange={(e) => setEvalPolicy(e.target.value)}
                      rows={8}
                      spellCheck={false}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <Button type="submit" disabled={policyBusy}>
                    Evaluate policy
                  </Button>
                </form>
                {evalDecision && <DecisionCard decision={evalDecision} />}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Automation rules</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={runRules} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="rule-trigger">Trigger event</Label>
                  <Input id="rule-trigger" value={ruleTrigger} onChange={(e) => setRuleTrigger(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rule-action">Action</Label>
                  <Input id="rule-action" value={ruleAction} onChange={(e) => setRuleAction(e.target.value)} required />
                </div>
                <Button type="submit" disabled={policyBusy}>
                  Evaluate rules
                </Button>
              </form>
              {ruleResults && (
                <div className="space-y-2">
                  {ruleResults.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No enabled automation rules matched this trigger.</p>
                  ) : (
                    ruleResults.map((rule) => (
                      <div key={rule.ruleId} className="rounded-lg border p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{rule.ruleName}</span>
                          <Badge variant={rule.decision.allow ? 'secondary' : 'destructive'}>
                            {rule.decision.allow ? 'allow' : 'deny'}
                          </Badge>
                          <span className="font-mono text-[10px] text-muted-foreground">{rule.ruleId}</span>
                        </div>
                        {rule.decision.reason && (
                          <p className="mt-1 text-xs text-muted-foreground">{rule.decision.reason}</p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ DR drills ------------------------------ */}
        <TabsContent value="drills" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="drill-env">Environment</Label>
                <Input
                  id="drill-env"
                  value={drillEnv}
                  onChange={(e) => setDrillEnv(e.target.value)}
                  className="w-44"
                />
              </div>
              <label className="flex h-10 items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={confirmProd} onChange={(e) => setConfirmProd(e.target.checked)} />
                Confirm production drill
              </label>
            </div>
            <Button variant="outline" size="sm" onClick={() => void loadDrills()} disabled={drillsBusy} className="gap-1.5">
              <RefreshCw className={drillsBusy ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
            </Button>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Drill definitions</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Drill</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Allowed environments</TableHead>
                    <TableHead>RTO / RPO</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {drills.map((drill) => (
                    <TableRow key={drill.id}>
                      <TableCell>
                        <div className="font-medium">{drill.name}</div>
                        <div className="font-mono text-[10px] text-muted-foreground">{drill.id}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary">{drill.type}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {drill.safety.allowedEnvironments.join(', ')}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {Math.round(drill.successCriteria.rtoMs / 1000)}s / {Math.round(drill.successCriteria.rpoMs / 1000)}s
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" onClick={() => void executeDrill(drill.id)} className="gap-1.5">
                          <Play className="h-3.5 w-3.5" /> Execute
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-3 text-xs text-muted-foreground">
                Drills run asynchronously. Production environments require the confirmation checkbox and a maintenance window.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Executions</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Execution</TableHead>
                    <TableHead>Drill</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>RTO / RPO</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {executions.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                        No drill executions yet.
                      </TableCell>
                    </TableRow>
                  ) : (
                    executions.map((execution) => (
                      <TableRow key={execution.id}>
                        <TableCell className="font-mono text-[10px]">{execution.id}</TableCell>
                        <TableCell className="text-xs">{execution.definitionId}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              execution.status === 'failed'
                                ? 'destructive'
                                : execution.status === 'completed'
                                  ? 'secondary'
                                  : 'outline'
                            }
                          >
                            {execution.status}
                            {execution.status === 'completed' ? (execution.passed ? ' · passed' : ' · failed') : ''}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {new Date(execution.startedAt).toLocaleString()}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {execution.rtoAchievedMs != null ? `${Math.round(execution.rtoAchievedMs / 1000)}s` : '—'} /{' '}
                          {execution.rpoAchievedMs != null ? `${Math.round(execution.rpoAchievedMs / 1000)}s` : '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex gap-1">
                            <Button variant="outline" size="sm" onClick={() => void inspectExecution(execution.id)}>
                              Details
                            </Button>
                            {execution.status === 'running' && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void cancelExecution(execution.id)}
                                className="gap-1 text-destructive"
                              >
                                <Square className="h-3 w-3" /> Cancel
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
              {selectedExecution && (
                <div className="mt-4">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-xs font-medium text-muted-foreground">
                      Execution {selectedExecution.id}
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedExecution(null)}>
                      Close
                    </Button>
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-[11px]">
                    {JSON.stringify(selectedExecution, null, 2)}
                  </pre>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DecisionCard({ decision }: { decision: PolicyDecision }) {
  return (
    <div
      className={`mt-4 rounded-lg border p-3 text-sm ${
        decision.allow
          ? 'border-green-300 bg-green-50 text-green-800'
          : 'border-destructive/40 bg-destructive/10 text-destructive'
      }`}
    >
      <div className="flex items-center gap-2 font-medium">
        {decision.allow ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
        {decision.allow ? 'Allowed' : 'Denied'}
        {decision.policyId && <span className="font-mono text-[10px] opacity-70">{decision.policyId}</span>}
      </div>
      {decision.reason && <p className="mt-1 text-xs opacity-80">{decision.reason}</p>}
    </div>
  );
}
