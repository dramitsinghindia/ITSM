'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { Layout } from '@/components/layout';
import { Mail, ShieldCheck, RefreshCw } from 'lucide-react';

export default function HomePage() {
  const { isLoading, isAuthenticated, user } = useAuth();
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!isLoading) setReady(true);
  }, [isLoading]);

  useEffect(() => {
    if (ready && isAuthenticated) {
      router.push('/workspace');
    }
  }, [ready, isAuthenticated, router]);

  if (!ready) {
    return (
      <div className="flex h-screen flex-col items-center justify-center">
        <RefreshCw className="h-8 w-8 animate-spin mb-4" />
        <p className="text-muted-foreground">Loading session…</p>
      </div>
    );
  }

  if (isAuthenticated) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 text-center p-6">
        <div className="flex flex-col items-center gap-3">
          <Mail className="h-16 w-16 text-primary" />
          <h1 className="text-3xl font-bold">Welcome back, {user?.name}</h1>
          <p className="text-muted-foreground max-w-md">
            IT Service Management Platform — Enterprise Edition
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => router.push('/workspace')}
            className="px-6 py-3 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition"
          >
            Open Workspace
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 text-center p-6">
      <div className="flex flex-col items-center gap-3">
        <ShieldCheck className="h-16 w-16 text-primary" />
        <h1 className="text-3xl font-bold">ITSM Platform</h1>
        <p className="text-muted-foreground max-w-md">
          Sign in to access your agent workspace, SLA dashboard, and AI triage tools.
        </p>
      </div>
      <button
        onClick={() => router.push('/auth/login')}
        className="px-6 py-3 bg-primary text-primary-foreground rounded-lg font-medium hover:bg-primary/90 transition"
      >
        Sign in
      </button>
    </div>
  );
}