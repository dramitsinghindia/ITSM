'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { adminApi } from '@/lib/api';
import type { AdminUser } from '@/lib/types';

const ROLE_OPTIONS = [
  { value: '', label: 'All roles' },
  { value: 'tenant_admin', label: 'Tenant admin' },
  { value: 'change_manager', label: 'Change manager' },
  { value: 'tier2_specialist', label: 'Tier 2 specialist' },
  { value: 'tier1_agent', label: 'Tier 1 agent' },
  { value: 'end_user', label: 'End user' },
];

const ROLE_HELP: Array<{ role: string; summary: string }> = [
  { role: 'tenant_admin', summary: 'Full tenant administration, AI operations, secrets, audit and settings.' },
  { role: 'change_manager', summary: 'Group management, SLA write access, reports and audit log review.' },
  { role: 'tier2_specialist', summary: 'Agent capabilities plus assignment and AI read access.' },
  { role: 'tier1_agent', summary: 'Ticket read/create/write/transition, SLA read, KB read and CMDB read.' },
  { role: 'end_user', summary: 'Read own tickets, create tickets for themselves and read permitted KB articles.' },
];

export default function AdminUsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [active, setActive] = useState('');

  const load = useCallback(async (query: { q: string; role: string; active: string }) => {
    setLoading(true);
    setError(null);
    try {
      setUsers(await adminApi.users({ q: query.q, role: query.role, active: query.active, limit: 500 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load({ q, role, active }), 250);
    return () => clearTimeout(timer);
  }, [q, role, active, load]);

  const counts = useMemo(() => {
    const byRole: Record<string, number> = {};
    for (const user of users) {
      for (const r of user.roles) byRole[r] = (byRole[r] ?? 0) + 1;
    }
    return byRole;
  }, [users]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Users &amp; Roles</h1>
          <p className="text-sm text-muted-foreground">Read-only directory of accounts in the current tenant.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load({ q, role, active })} disabled={loading} className="gap-1.5">
          <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} /> Refresh
        </Button>
      </header>

      {error && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {ROLE_OPTIONS.filter((o) => o.value).map((option) => (
          <Card key={option.value}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-xs font-medium text-muted-foreground">{option.label}</CardTitle>
              <Users className="h-3.5 w-3.5 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{counts[option.value] ?? 0}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name or email…"
                className="pl-8"
                aria-label="Search users"
              />
            </div>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              aria-label="Filter by role"
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              {ROLE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              value={active}
              onChange={(e) => setActive(e.target.value)}
              aria-label="Filter by status"
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">All statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Roles</TableHead>
                <TableHead>Groups</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.length === 0 && !loading ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                    No users match these filters.
                  </TableCell>
                </TableRow>
              ) : (
                users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell>
                      <div className="font-medium">{user.displayName}</div>
                      <div className="text-xs text-muted-foreground">{user.email}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {user.roles.map((r) => (
                          <Badge key={r} variant={r === 'tenant_admin' ? 'default' : 'secondary'}>
                            {r}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {user.groups.length === 0 ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          user.groups.map((group) => (
                            <Badge key={group} variant="outline">
                              {group}
                            </Badge>
                          ))
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={user.active ? 'secondary' : 'destructive'}>
                        {user.active ? 'Active' : 'Inactive'}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {new Date(user.createdAt).toLocaleDateString()}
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
          <CardTitle className="text-base">Role reference</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {ROLE_HELP.map((item) => (
            <div key={item.role} className="rounded-lg border p-3">
              <Badge variant="secondary">{item.role}</Badge>
              <p className="mt-1.5 text-xs text-muted-foreground">{item.summary}</p>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
