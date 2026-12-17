'use client';

import { useSyncExternalStore } from 'react';

/**
 * One shared one-second ticker for every countdown on the page. A hundred SLA
 * badges subscribe to the same interval instead of each owning a timer, and
 * the interval stops when the last badge unmounts.
 */
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Current time in epoch ms, updated every second. Returns 0 during server render. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => 0);
}
