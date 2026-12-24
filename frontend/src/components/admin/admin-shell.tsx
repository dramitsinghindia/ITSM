'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  ArrowLeft,
  ArrowUpCircle,
  Building2,
  LayoutDashboard,
  LogOut,
  Settings,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

const NAV = [
  { href: '/admin', label: 'Overview', icon: LayoutDashboard, adminOnly: true },
  { href: '/admin/tenants', label: 'Tenant', icon: Building2, adminOnly: true },
  { href: '/admin/users', label: 'Users & Roles', icon: Users, adminOnly: true },
  { href: '/admin/escalation', label: 'Escalation', icon: ArrowUpCircle, adminOnly: true },
  { href: '/admin/audit', label: 'Audit & Compliance', icon: ShieldAlert, adminOnly: false },
  { href: '/admin/operations', label: 'Operations', icon: Activity, adminOnly: true },
  { href: '/admin/settings', label: 'Settings & Catalog', icon: Settings, adminOnly: true },
];

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const isAdmin = !!user?.roles.includes('tenant_admin');
  const items = NAV.filter((item) => isAdmin || !item.adminOnly);
  const auditOnlyBlocked = !isAdmin && pathname !== '/admin/audit';

  return (
    <div className="flex min-h-screen bg-muted/20">
      <aside className="hidden w-64 flex-col border-r bg-background md:flex">
        <div className="flex h-16 items-center gap-2 border-b px-5">
          <ShieldAlert className="h-5 w-5 text-primary" />
          <div>
            <div className="text-sm font-semibold leading-tight">Admin Console</div>
            <div className="text-[11px] text-muted-foreground">Operations & governance</div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 p-3">
          {items.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="space-y-3 border-t p-4">
          <div className="flex items-center gap-3 px-1">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground">
              {user?.name?.charAt(0)?.toUpperCase() ?? 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{user?.name}</div>
              <div className="truncate text-xs text-muted-foreground">{user?.email}</div>
              <div className="mt-1 flex flex-wrap gap-1">
                {user?.roles.map((role) => (
                  <Badge key={role} variant="secondary" className="px-1.5 py-0 text-[10px]">
                    {role}
                  </Badge>
                ))}
              </div>
            </div>
          </div>
          <Link
            href="/workspace"
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to workspace
          </Link>
          <Button variant="outline" size="sm" className="w-full justify-start gap-2" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" /> Sign out
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-3 border-b bg-background px-4 md:px-6">
          <div className="flex items-center gap-2 md:hidden">
            <ShieldAlert className="h-5 w-5 text-primary" />
            <span className="text-sm font-semibold">Admin Console</span>
          </div>
          <div className="hidden items-center gap-2 text-xs text-muted-foreground md:flex">
            <Link href="/workspace" className="hover:text-foreground">
              Workspace
            </Link>
            <span>/</span>
            <span className="text-foreground">Admin</span>
            <span>/</span>
            <span className="capitalize text-foreground">{pathname.split('/').filter(Boolean).slice(1).join(' / ') || 'Overview'}</span>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="hidden sm:inline-flex">
              {user?.roles[0] ?? 'user'}
            </Badge>
            <Button variant="ghost" size="sm" onClick={() => void logout()} className="gap-2 md:hidden">
              <LogOut className="h-4 w-4" /> Sign out
            </Button>
          </div>
        </header>

        <div className="border-b bg-background px-4 py-2 md:hidden">
          <div className="flex gap-1 overflow-x-auto">
            {items.map((item) => {
              const active = item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs ${
                    active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>

        <main className="flex-1 overflow-y-auto p-4 md:p-6">
          {auditOnlyBlocked ? (
            <div className="mx-auto max-w-lg rounded-xl border bg-background p-6 text-center">
              <ShieldAlert className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
              <h1 className="text-lg font-semibold">Audit-only access</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Your role can review the audit trail but cannot change tenant settings or operations.
              </p>
              <Button asChild className="mt-4">
                <Link href="/admin/audit">Open Audit &amp; Compliance</Link>
              </Button>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
