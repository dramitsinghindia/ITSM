'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { notificationsApi } from '@/lib/api';
import type { Notification } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Fired on window when the live stream says this user has a new notification. */
export const NOTIFICATIONS_CHANGED = 'itsm:notifications-changed';

export function NotificationBell({ onOpenTicket }: { onOpenTicket: (ticketId: string) => void }) {
  const [items, setItems] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setItems(await notificationsApi.list(20));
    } catch {
      // The bell is secondary; a failed refresh keeps the last list.
    }
  }, []);

  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(NOTIFICATIONS_CHANGED, onChange);
    // Fallback in case the live stream is unavailable.
    const poll = setInterval(onChange, 60_000);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChange);
      clearInterval(poll);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !panel.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const unread = items.filter((n) => !n.isRead).length;

  async function openItem(n: Notification) {
    if (!n.isRead) {
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
      void notificationsApi.markRead(n.id).catch(() => undefined);
    }
    setOpen(false);
    if (n.ticketId) onOpenTicket(n.ticketId);
  }

  return (
    <div className="relative" ref={panel}>
      <Button
        variant="ghost"
        size="icon"
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell className="h-4 w-4" aria-hidden />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-lg border bg-popover p-1 shadow-lg" role="dialog" aria-label="Notifications">
          <p className="px-3 py-2 text-xs font-semibold">Notifications</p>
          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing yet</p>}
            {items.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => void openItem(n)}
                className={cn('w-full rounded-md px-3 py-2 text-left text-sm hover:bg-accent', !n.isRead && 'bg-primary/5')}
              >
                <span className="flex items-center gap-2 font-medium">
                  {!n.isRead && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                  {n.title}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">{n.body}</span>
                <time className="mt-0.5 block text-[10px] text-muted-foreground" dateTime={n.createdAt}>
                  {new Date(n.createdAt).toLocaleString()}
                </time>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
