import type {
  EscalationPolicy,
  EscalationSettings,
  TicketEscalation,
  Activity,
  Ticket,
  TicketStatus,
  User,
  AuthTokens,
  LoginCredentials,
  OidcLoginPayload,
  Notification,
  Tenant,
  NewTicketInput,
  TicketFormOptions,
  AdminUser,
  AuditListResponse,
  OutboxStats,
  OutboxDeadEvent,
  SlaPolicySummary,
  CatalogItemSummary,
  ChainVerification,
  ArchiveManifest,
  SecretMetadata,
  PolicyDecision,
  DrillDefinition,
  DrillExecution,
} from './types';

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api';
const STORAGE_KEY = 'itsm.auth';

let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshing: Promise<AuthTokens> | null = null;

// Restore the session so a page reload does not log the user out.
if (typeof window !== 'undefined') {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as { at: string; rt: string } | null;
    if (saved?.at && saved?.rt) {
      accessToken = saved.at;
      refreshToken = saved.rt;
    }
  } catch {
    // Corrupt storage: start signed out.
  }
}

function persist() {
  if (typeof window === 'undefined') return;
  if (accessToken && refreshToken) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ at: accessToken, rt: refreshToken }));
  } else {
    window.localStorage.removeItem(STORAGE_KEY);
  }
}

export function setTokens(at: string, rt: string) {
  accessToken = at;
  refreshToken = rt;
  persist();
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
  persist();
}

/** Unwrap the backend ResponseInterceptor envelope: { success, ..., data: <payload> }. */
function unwrap<T>(json: unknown): T {
  if (json && typeof json === 'object' && 'success' in json && 'data' in json) {
    return (json as { data: T }).data;
  }
  return json as T;
}

async function request<T>(path: string, init?: RequestInit, options?: { skipAuth?: boolean; retried?: boolean }): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };

  if (!options?.skipAuth && accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  // Auto-refresh once on 401
  if (res.status === 401 && refreshToken && !options?.retried && !path.startsWith('/auth/')) {
    try {
      const refreshed = await refreshAccessToken();
      setTokens(refreshed.accessToken, refreshed.refreshToken);
    } catch {
      clearTokens();
      throw new ApiError(401, 'Session expired. Please log in again.');
    }
    return request<T>(path, init, { ...options, retried: true });
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
    const message = Array.isArray(body?.message) ? body!.message.join('; ') : body?.message;
    throw new ApiError(res.status, message ?? `Request failed (${res.status})`);
  }

  if (res.status === 204) return undefined as T;
  return unwrap<T>(await res.json());
}

/** Concurrent 401s share one refresh, so a rotated refresh token is never replayed. */
function refreshAccessToken(): Promise<AuthTokens> {
  if (!refreshing) {
    refreshing = (async () => {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) throw new ApiError(res.status, 'Refresh failed');
      return unwrap<AuthTokens>(await res.json());
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

// ========== Auth ==========

export const authApi = {
  login: (credentials: LoginCredentials) =>
    request<AuthTokens>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    }, { skipAuth: true }),

  oidcLogin: (payload: OidcLoginPayload) =>
    request<AuthTokens>('/auth/login/oidc', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { skipAuth: true }),

  refresh: () => refreshAccessToken(),

  logout: () =>
    request<{ message: string }>('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken }) }),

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
    description: raw.description ?? '',
    status: raw.status,
    priority: raw.priority,
    category: raw.category_name ?? raw.category ?? null,
    isMajor: raw.is_major ?? false,
    childCount: raw.child_count ?? 0,
    requester: { id: raw.requester_id, name: raw.requester_name ?? 'Unknown' },
    assignee: raw.assignee_id ? { id: raw.assignee_id, name: raw.assignee_name ?? 'Unknown' } : null,
    assignmentGroup: raw.assignment_group_id ? { id: raw.assignment_group_id, name: raw.assignment_group_name ?? 'Unknown' } : null,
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

  get: (ticketId: string) => request<any>(`/tickets/${ticketId}`).then(mapTicket),

  create: (input: NewTicketInput) =>
    request<any>('/tickets', { method: 'POST', body: JSON.stringify(input) }).then(mapTicket),

  options: () => request<TicketFormOptions>('/tickets/options'),

  activity: (ticketId: string) => request<Activity[]>(`/tickets/${ticketId}/activity`),

  transition: (ticketId: string, to: TicketStatus, version: number, note?: string) =>
    request<any>(`/tickets/${ticketId}/transition`, {
      method: 'POST',
      body: JSON.stringify({ to, version, note }),
    }).then(mapTicket),

  comment: (ticketId: string, body: string, internal: boolean) =>
    request<Activity>(`/tickets/${ticketId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body, internal }),
    }),

  acceptTriage: (ticketId: string, version: number) =>
    request<any>(`/tickets/${ticketId}/triage/accept`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }).then(mapTicket),

  slaInstances: (ticketId: string) => request<any>(`/sla/instances/${ticketId}`),

  /** EventSource cannot set headers, so the access token goes in the query string. */
  streamUrl: (queue: string) =>
    `${API_BASE}/tickets/stream?queue=${encodeURIComponent(queue)}&access_token=${encodeURIComponent(accessToken ?? '')}`,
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
  create: (body: { name: string; slug: string; settings?: Record<string, unknown> }) =>
    request<Tenant>('/admin/tenants', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: Partial<Pick<Tenant, 'name' | 'slug' | 'settings'>>) =>
    request<Tenant>(`/admin/tenants/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  delete: (id: string) => request<void>(`/admin/tenants/${id}`, { method: 'DELETE' }),
};

// ========== Admin & operations ==========

function queryString(params: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
  }
  const out = qs.toString();
  return out ? `?${out}` : '';
}

function encodeSecretPath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export const adminApi = {
  users: (params: { q?: string; role?: string; active?: string; limit?: number } = {}) =>
    request<AdminUser[]>(`/admin/users${queryString(params)}`),

  audit: (params: { limit?: number; offset?: number; action?: string; entityType?: string; actorId?: string; q?: string } = {}) =>
    request<AuditListResponse>(`/admin/audit${queryString(params)}`),

  outboxStats: () => request<OutboxStats>('/admin/outbox/stats'),
  outboxDead: () => request<OutboxDeadEvent[]>('/admin/outbox/dead'),
  retryOutbox: (id: string) => request<void>(`/admin/outbox/${id}/retry`, { method: 'POST' }),
};

export const aiAdminApi = {
  listSecrets: (prefix = '', backend = 'memory') =>
    request<string[]>(`/ai/secrets${queryString({ prefix, backend })}`),

  getSecret: (path: string, backend = 'memory') =>
    request<{ path: string; value: string }>(`/ai/secrets/${encodeSecretPath(path)}${queryString({ backend })}`),

  setSecret: (path: string, value: string, backend = 'memory', metadata?: Record<string, unknown>) =>
    request<{ ok: boolean }>('/ai/secrets', {
      method: 'POST',
      body: JSON.stringify({ path, value, backend, metadata }),
    }),

  deleteSecret: (path: string, backend = 'memory') =>
    request<{ ok: boolean }>(`/ai/secrets/${encodeSecretPath(path)}${queryString({ backend })}`, { method: 'DELETE' }),

  rotateSecret: (path: string, generator: 'uuid' | 'hex' | 'base64' | 'timestamp', backend = 'memory') =>
    request<SecretMetadata>(`/ai/secrets/${encodeSecretPath(path)}/rotate${queryString({ backend })}`, {
      method: 'POST',
      body: JSON.stringify({ generator }),
    }),

  rotationCheck: (backend = 'memory') =>
    request<{ rotated: string[]; errors: Record<string, string> }>(`/ai/secrets/rotation-check${queryString({ backend })}`, {
      method: 'POST',
    }),

  verifyChain: () => request<ChainVerification>('/ai/audit/verify-chain', { method: 'POST', body: JSON.stringify({}) }),
  archive: (batchSize = 500) =>
    request<ArchiveManifest[]>('/ai/audit/archive', { method: 'POST', body: JSON.stringify({ batchSize }) }),
  verifyArchive: (manifest: ArchiveManifest) =>
    request<{ ok: boolean; reason?: string; [key: string]: unknown }>('/ai/audit/verify-archive', {
      method: 'POST',
      body: JSON.stringify({ manifest }),
    }),

  evaluatePolicy: (payload: Record<string, unknown>) =>
    request<PolicyDecision>('/ai/policy/evaluate', { method: 'POST', body: JSON.stringify(payload) }),
  authorize: (payload: { action: string; resource?: Record<string, unknown>; data?: Record<string, unknown> }) =>
    request<PolicyDecision>('/ai/policy/authorize', { method: 'POST', body: JSON.stringify(payload) }),
  evaluateRules: (payload: { triggerEvent: string; action: string; resource?: Record<string, unknown> }) =>
    request<Array<{ ruleId: string; ruleName: string; decision: PolicyDecision; actions: unknown[] }>>(
      '/ai/policy/rules',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  listDrills: () => request<DrillDefinition[]>('/ai/dr-drills'),
  getDrill: (id: string) => request<DrillDefinition>(`/ai/dr-drills/${encodeURIComponent(id)}`),
  executeDrill: (id: string, environment = 'staging', confirmProduction = false) =>
    request<DrillExecution>(`/ai/dr-drills/${encodeURIComponent(id)}/execute`, {
      method: 'POST',
      body: JSON.stringify({ environment, confirmProduction }),
    }),
  listExecutions: () => request<DrillExecution[]>('/ai/dr-drills/executions'),
  getExecution: (id: string) => request<DrillExecution>(`/ai/dr-drills/executions/${encodeURIComponent(id)}`),
  cancelExecution: (id: string) =>
    request<{ ok: boolean }>(`/ai/dr-drills/executions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),

  spiffeIdentity: () => request<Record<string, unknown>>('/ai/spiffe/identity'),
};

export const slaApi = {
  policies: () => request<SlaPolicySummary[]>('/sla/policies'),
};

export const catalogApi = {
  list: () => request<CatalogItemSummary[]>('/ai/service-request/catalog'),
};

export const healthApi = {
  get: () => request<Record<string, unknown>>('/health'),
};

export const escalationApi = {
  get: (ticketId: string) => request<TicketEscalation>(`/tickets/${ticketId}/escalation`),
  escalate: (ticketId: string, body: { path: 'expert' | 'management'; reason: string; transfer: boolean }) =>
    request<TicketEscalation>(`/tickets/${ticketId}/escalation`, { method: 'POST', body: JSON.stringify(body) }),
  acknowledge: (ticketId: string, note?: string) =>
    request<TicketEscalation>(`/tickets/${ticketId}/escalation/acknowledge`, { method: 'POST', body: JSON.stringify({ note }) }),

  settings: () => request<EscalationSettings>('/admin/escalation'),
  applyTemplate: (template: string) =>
    request<EscalationSettings>('/admin/escalation/template', { method: 'POST', body: JSON.stringify({ template }) }),
  savePolicy: ({ id, name, match, businessHours, requireNote, steps, fallback, version }: EscalationPolicy) =>
    request<EscalationSettings>(`/admin/escalation/policies/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name, match, businessHours, requireNote, steps, fallback, version }),
    }),
  setNextGroup: (groupId: string, id: string | null) =>
    request<EscalationSettings>(`/admin/escalation/groups/${groupId}/next`, { method: 'PUT', body: JSON.stringify({ id }) }),
  setManager: (userId: string, id: string | null) =>
    request<EscalationSettings>(`/admin/escalation/users/${userId}/manager`, { method: 'PUT', body: JSON.stringify({ id }) }),
};
