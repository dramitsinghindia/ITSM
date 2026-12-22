'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Reports are consolidated into the dashboard overview. Keep this route as a
 * client-side redirect so old links and bookmarks do not 404.
 */
export default function ReportsPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/dashboard');
  }, [router]);

  return (
    <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">
      Opening dashboard…
    </div>
  );
}
