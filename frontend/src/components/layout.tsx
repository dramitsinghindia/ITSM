'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LogOut, Settings, ShieldAlert, Users, Ticket, LayoutDashboard } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { notificationsApi } from '@/lib/api';
import type { Notification } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Bell } from 'lucide-react';

const NAV_ITEMS = [
  { href: '/workspace', label: 'Workspace', icon: Ticket, adminOnly: false, auditOnly: false },
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, adminOnly: false, auditOnly: false },
  { href: '/admin', label: 'Admin Console', icon: ShieldAlert, adminOnly: true, auditOnly: false },
  { href: '/admin/users', label: 'Users', icon: Users, adminOnly: true, auditOnly: false },
  { href: '/admin/audit', label: 'Audit Log', icon: ShieldAlert, adminOnly: false, auditOnly: true },
  { href: '/admin/settings', label: 'Settings', icon: Settings, adminOnly: true, auditOnly: false },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, logout, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifDropdown, setNotifDropdown] = useState(false);

  useEffect(() => {
    if (!isAuthenticated || isLoading) return;
    void loadNotifications();
    const iv = setInterval(loadNotifications, 30000);
    return () => clearInterval(iv);
  }, [isAuthenticated, isLoading]);

  async function loadNotifications() {
    try {
      const list = await notificationsApi.list(20, false);
      setNotifications(list);
      setUnreadCount(list.filter((n) => !n.isRead).length);
    } catch {
      // silent
    }
  }

  if (isLoading) return null;
  if (!isAuthenticated) return null;

  const isAdmin = !!user?.roles.includes('tenant_admin');
  const canAudit = isAdmin || !!user?.roles.includes('change_manager');
  const visibleNav = NAV_ITEMS.filter((item) => (item.adminOnly ? isAdmin : item.auditOnly ? canAudit : true));

  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="hidden md:flex w-64 flex-col border-r border-border bg-background">
        <div className="flex h-16 items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <Ticket className="h-5 w-5 text-primary" />
            <span className="font-semibold tracking-tight">ITSM</span>
          </div>
        </div>
        <nav className="flex-1 flex flex-col p-4 space-y-1">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <button
                key={item.href}
                onClick={() => router.push(item.href)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="p-4 border-t border-border">
          <div className="flex items-center gap-3 px-2">
            <div className="h-8 w-8 rounded-full bg-primary flex items-center justify-center text-primary-foreground font-medium text-xs">
              {user?.name?.charAt(0)?.toUpperCase() ?? 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium truncate">{user?.name}</div>
              <div className="text-xs text-muted-foreground truncate">{user?.email}</div>
              <div className="mt-1 text-xs text-primary">
                {user?.roles.join(', ') || 'end_user'}
              </div>
            </div>
            <button
              onClick={logout}
              className="p-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="flex h-16 items-center justify-between border-b border-border bg-background px-4">
          <div className="flex items-center gap-2 md:hidden">
            <button className="p-2 text-muted-foreground hover:bg-accent rounded-lg" aria-label="Menu">
              <span className="relative inline-block h-[5px] w-[24px] bg-current rounded">
                <span className="absolute -top-2.5 left-0 block h-[5px] w-full bg-current rounded" />
                <span className="absolute top-2.5 left-0 block h-[5px] w-full bg-current rounded" />
              </span>
            </button>
          </div>
          <div className="flex-1 max-w-md">
            <Input
              placeholder="Search tickets, knowledge, CIs…"
              className="h-9 pl-9"
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setNotifDropdown(!notifDropdown)}
              className="relative p-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg transition"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-red-500 border-2 border-background" />
              )}
            </button>
            <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-muted text-xs text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
              {user?.name}
            </div>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4">{children}</main>
      </div>

      {notifDropdown && (
        <div className="fixed top-16 right-4 w-80 mt-1 bg-popover border border-border rounded-lg shadow-lg p-2 z-50 animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center justify-between px-3 py-2 border-b border-border">
            <span className="text-xs font-semibold">Notifications</span>
            <button
              onClick={() => setNotifDropdown(false)}
              className="p-1 text-muted-foreground hover:bg-accent rounded"
              aria-label="Close"
            >
              <span className="h-4 w-4">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </span>
            </button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="px-3 py-2 text-sm text-muted-foreground">No new notifications</div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    void notificationsApi.markRead(n.id);
                    setUnreadCount((c) => Math.max(0, c - 1));
                  }}
                  className="w-full px-3 py-2 text-sm hover:bg-accent rounded transition"
                >
                  <div className="font-medium">{n.title}</div>
                  <div className="text-xs text-muted-foreground truncate">{n.body}</div>
                  <div className="text-[10px] text-muted-foreground mt-1">
                    {new Date(n.createdAt).toLocaleString()}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}