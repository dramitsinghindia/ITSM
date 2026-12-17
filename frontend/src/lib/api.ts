import type { Activity, Ticket, TicketStatus } from './types';

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(res.status, body?.message ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  listQueue: (queue: string) => request<Ticket[]>(`/tickets?queue=${encodeURIComponent(queue)}&open=true`),
  activity: (ticketId: string) => request<Activity[]>(`/tickets/${ticketId}/activity`),
  /** `version` is the optimistic-concurrency token; the server answers 409 when it is stale. */
  transition: (ticketId: string, to: TicketStatus, version: number, note?: string) =>
    request<Ticket>(`/tickets/${ticketId}/transition`, { method: 'POST', body: JSON.stringify({ to, version, note }) }),
  comment: (ticketId: string, body: string, internal: boolean) =>
    request<Activity>(`/tickets/${ticketId}/comments`, { method: 'POST', body: JSON.stringify({ body, internal }) }),
  acceptTriage: (ticketId: string, version: number) =>
    request<Ticket>(`/tickets/${ticketId}/triage/accept`, { method: 'POST', body: JSON.stringify({ version }) }),
};
