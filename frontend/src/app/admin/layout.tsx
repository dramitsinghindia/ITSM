'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { AdminShell } from '@/components/admin/admin-shell';
import { Button } from '@/components/ui/button';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, isLoading, isAuthenticated } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.replace('/auth/login');
  }, [isLoading, isAuthenticated, router]);

  if (isLoading || !isAuthenticated) {
    return (
      <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">
        Loading session…
      </div>
    );
  }

  const canAudit = !!user?.roles.includes('tenant_admin') || !!user?.roles.includes('change_manager');
  if (!canAudit) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <div className="max-w-md rounded-xl border bg-background p-6 text-center shadow-sm">
          <ShieldAlert className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <h1 className="text-lg font-semibold">Administrator access required</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your account does not have permission to open the admin console.
          </p>
          <Button asChild className="mt-4">
            <Link href="/workspace">Back to workspace</Link>
          </Button>
        </div>
      </div>
    );
  }

  return <AdminShell>{children}</AdminShell>;
}
