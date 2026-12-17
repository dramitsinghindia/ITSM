import type {
  Activity,
  Ticket,
  TicketStatus,
  User,
  AuthTokens,
  LoginCredentials,
  OidcLoginPayload,
  Notification,
  Tenant,
} from './types';

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api';

let accessToken: string | null = null;
let refreshToken: string | null = null;

export function setTokens(at: string, rt: string) {
  accessToken = at;
  refreshToken = rt;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getRefreshToken(): string | null {
  return refreshToken;
}

export function clearTokens() {
  accessToken = null;
  refreshToken = null;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  options?: { skipAuth?: boolean }
): Promise<T> {
  const extraHeaders = init?.headers as Record<string, string> | undefined;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  };

  if (!options?.skipAuth && accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  // Auto-refresh on 401
  if (res.status === 401 && refreshToken && !path.includes('/auth/refresh')) {
    try {
      const refreshed = await refreshAccessToken();
      accessToken = refreshed.accessToken;
      refreshToken = refreshed.refreshToken;
      headers['Authorization'] = `Bearer ${accessToken}`;
      return request<T>(path, init, options);
    } catch {
      clearTokens();
      throw new ApiError(401, 'Session expired. Please log in again.');
    }
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(res.status, body?.message ?? `Request failed (${res.status})`);
  }

  if (res.status === 204) return undefined as T;

  const json = await res.json();
  // Unwrap ResponseInterceptor wrapper: { success, timestamp, correlationId, path, method, data: <payload> }
  return (json?.data ?? json) as T;
}

async function refreshAccessToken(): Promise<AuthTokens> {
  const res = await fetch(`${API_BASE}/api/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  if (!res.ok) throw new Error('Refresh failed');
  const data = await res.json();
  return data.data as AuthTokens;
}

// ========== Auth ==========

export const authApi = {
  login: (credentials: LoginCredentials) =>
    request<AuthTokens>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    }),

  oidcLogin: (payload: OidcLoginPayload) =>
    request<AuthTokens>('/auth/login/oidc', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  refresh: () => request<AuthTokens>('/auth/refresh', { method: 'POST' }),

  logout: () =>
    request<{ message: string }>('/auth/logout', { method: 'POST' }),

  logoutAll: () =>
    request<{ message: string }>('/auth/logout/all', { method: 'POST' }),

  me: () => request<User>('/auth/me'),
};

// ========== Tickets ==========

function mapTicket(raw: any): Ticket {
  return {
    id: raw.id,
    number: raw.number,
    title: raw.title,
    description: raw.description,
    status: raw.status,
    priority: raw.priority,
    category: raw.category_name ?? raw.category ?? null,
    isMajor: raw.is_major ?? false,
    childCount: raw.child_count ?? 0,
    requester: { id: raw.requester_id, name: raw.requester_name },
    assignee: raw.assignee_id ? { id: raw.assignee_id, name: raw.assignee_name } : null,
    assignmentGroup: raw.assignment_group_id ? { id: raw.assignment_group_id, name: raw.assignment_group_name } : null,
    sla: raw.sla ?? null,
    aiTriage: raw.ai_triage ?? null,
    version: raw.version,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

export const ticketsApi = {
  listQueue: (queue: string) =>
    request<any[]>(`/tickets?queue=${encodeURIComponent(queue)}&open=true`).then((rows) => rows.map(mapTicket)),

  get: (ticketId: string) =>
    request<any>(`/tickets/${ticketId}`).then(mapTicket),

  activity: (ticketId: string) => request<Activity[]>(`/tickets/${ticketId}/activity`),

  transition: (ticketId: string, to: TicketStatus, version: number, note?: string) =>
    request<Ticket>(`/tickets/${ticketId}/transition`, {
      method: 'POST',
      body: JSON.stringify({ to, version, note }),
    }),

  comment: (ticketId: string, body: string, internal: boolean) =>
    request<Activity>(`/tickets/${ticketId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body, internal }),
    }),

  acceptTriage: (ticketId: string, version: number) =>
    request<Ticket>(`/tickets/${ticketId}/triage/accept`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),

  slaInstances: (ticketId: string) =>
    request<any>(`/sla/instances/${ticketId}`),
};

// ========== Notifications ==========

export const notificationsApi = {
  list: (limit = 50, unread = false) =>
    request<Notification[]>(`/notifications?limit=${limit}&unread=${unread}`),

  markRead: (id: string) =>
    request<{ message: string }>(`/notifications/${id}/read`, { method: 'POST' }),
};

// ========== Tenants (admin) ==========

export const tenantsApi = {
  list: () => request<Tenant[]>(`/admin/tenants`),
  get: (id: string) => request<Tenant>(`/admin/tenants/${id}`),
  create: (body: { name: string; domain: string; settings?: Record<string, unknown> }) =>
    request<Tenant>('/admin/tenants', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: Partial<Tenant>) =>
    request<Tenant>(`/admin/tenants/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  delete: (id: string) => request<void>(`/admin/tenants/${id}`, { method: 'DELETE' }),
};