'use client';

import { useCallback, useEffect, useState } from 'react';
import { Building2, Plus, RefreshCw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { tenantsApi } from '@/lib/api';
import type { Tenant } from '@/lib/types';

export default function AdminTenantsPage() {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [settingsText, setSettingsText] = useState('{}');
  const [saving, setSaving] = useState(false);

  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newSettingsText, setNewSettingsText] = useState('{}');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await tenantsApi.list();
      setTenants(list);
      const current = list[0];
      if (current) {
        setName(current.name);
        setSettingsText(JSON.stringify(current.settings ?? {}, null, 2));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load tenants');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = tenants[0] ?? null;

  async function saveTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      let settings: Record<string, unknown>;
      try {
        settings = JSON.parse(settingsText || '{}');
      } catch {
        throw new Error('Settings must be valid JSON');
      }
      const updated = await tenantsApi.update(current.id, { name: name.trim(), settings });
      setTenants([updated]);
      setNotice('Tenant settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save tenant');
    } finally {
      setSaving(false);
    }
  }

  async function createTenant(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      let settings: Record<string, unknown>;
      try {
        settings = JSON.parse(newSettingsText || '{}');
      } catch {
        throw new Error('Settings must be valid JSON');
      }
      const created = await tenantsApi.create({ name: newName.trim(), slug: newSlug.trim(), settings });
      setNotice(`Tenant ${created.slug} created.`);
      setNewName('');
      setNewSlug('');
      setNewSettingsText('{}');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tenant provisioning failed');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Tenant</h1>
          <p className="text-sm text-muted-foreground">Manage the current tenant profile and settings.</p>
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
      {notice && (
        <div role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800">
          {notice}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <Building2 className="h-4 w-4" /> Current tenant
          </CardTitle>
          {current && <Badge variant="outline">{current.slug}</Badge>}
        </CardHeader>
        <CardContent>
          {loading && !current ? (
            <p className="text-sm text-muted-foreground">Loading tenant…</p>
          ) : !current ? (
            <p className="text-sm text-muted-foreground">No tenant found.</p>
          ) : (
            <form onSubmit={saveTenant} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="tenant-name">Display name</Label>
                  <Input id="tenant-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
                </div>
                <div className="space-y-1.5">
                  <Label>Tenant ID</Label>
                  <div className="flex h-10 items-center rounded-md border bg-muted px-3 font-mono text-xs text-muted-foreground">
                    {current.id}
                  </div>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tenant-settings">Settings (JSON)</Label>
                <textarea
                  id="tenant-settings"
                  value={settingsText}
                  onChange={(e) => setSettingsText(e.target.value)}
                  rows={8}
                  spellCheck={false}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <p className="text-xs text-muted-foreground">
                  Free-form JSON stored on the tenant row. Keep secrets out of this field; use Operations → Secrets.
                </p>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">
                  Created {new Date(current.createdAt).toLocaleString()}
                </span>
                <Button type="submit" disabled={saving} className="gap-1.5">
                  <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save changes'}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Plus className="h-4 w-4" /> Provision a new tenant
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-xs text-muted-foreground">
            Platform-level provisioning requires <code className="rounded bg-muted px-1">PG_PROVISIONING_USER</code> on the backend.
            If it is not configured, the API will return a 403 explaining that provisioning is disabled.
          </p>
          <form onSubmit={createTenant} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="new-tenant-name">Name</Label>
                <Input id="new-tenant-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Example Corp" required maxLength={200} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-tenant-slug">Slug</Label>
                <Input id="new-tenant-slug" value={newSlug} onChange={(e) => setNewSlug(e.target.value)} placeholder="example-corp" required pattern="[a-z0-9-]{3,40}" />
                <p className="text-xs text-muted-foreground">3–40 lowercase letters, numbers, or hyphens.</p>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-tenant-settings">Settings (JSON)</Label>
              <textarea
                id="new-tenant-settings"
                value={newSettingsText}
                onChange={(e) => setNewSettingsText(e.target.value)}
                rows={4}
                spellCheck={false}
                className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <Button type="submit" disabled={creating} className="gap-1.5">
              <Plus className="h-4 w-4" /> {creating ? 'Provisioning…' : 'Create tenant'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
