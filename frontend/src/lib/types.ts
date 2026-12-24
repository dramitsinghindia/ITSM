export type TicketStatus =
  | 'new' | 'assigned' | 'in_progress' | 'pending_customer' | 'pending_vendor' | 'resolved' | 'closed' | 'cancelled';

export type SlaState = 'running' | 'paused' | 'met' | 'breached';

/** Shape returned by GET /api/tickets. All instants are ISO-8601 UTC. */
export interface SlaView {
  metric: 'response' | 'resolution';
  state: SlaState;
  /** True once the target has been exceeded, even while the clock still runs. */
  breached: boolean;
  /** Null while paused or finished. Already computed in business time by the server. */
  dueAt: string | null;
  /** Instants at which 75% and 90% of the target are reached; null once passed or paused. */
  warnAt: { 75: string | null; 90: string | null };
  /** Business time left, in ms. Sent for paused clocks so the badge can show what remains. */
  remainingMs: number;
}

export interface TriageSuggestion {
  source: 'knn' | 'llm' | 'none';
  category: { value: string; confidence: number } | null;
  assignmentGroup: { id: string; name: string; confidence: number } | null;
  confidence: number;
  evidence: string[];
  applied: boolean;
}

export interface Ticket {
  id: string;
  number: string;
  title: string;
  description: string;
  status: TicketStatus;
  priority: 1 | 2 | 3 | 4 | 5;
  category: string | null;
  isMajor: boolean;
  childCount: number;
  requester: { id: string; name: string };
  assignee: { id: string; name: string } | null;
  assignmentGroup: { id: string; name: string } | null;
  sla: SlaView | null;
  aiTriage: TriageSuggestion | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type TicketType = 'incident' | 'request' | 'problem' | 'change';

export interface NewTicketInput {
  type: TicketType;
  title: string;
  description?: string;
  /** 1 = whole organisation affected, 3 = one person. */
  impact?: 1 | 2 | 3;
  /** 1 = work stopped, 3 = inconvenience. */
  urgency?: 1 | 2 | 3;
  categoryId?: string;
  assignmentGroupId?: string;
}

export interface TicketFormOptions {
  categories: Array<{ id: string; name: string }>;
  /** Empty for end users, who cannot route tickets. */
  groups: Array<{ id: string; name: string }>;
}

export interface Activity {
  id: string;
  kind: 'comment' | 'work_note' | 'status' | 'sla' | 'system';
  author: string;
  body: string;
  at: string;
}

/** Board columns. Both Pending statuses share one column. */
export const COLUMNS = [
  { id: 'new', title: 'New', statuses: ['new', 'assigned'] },
  { id: 'in_progress', title: 'In progress', statuses: ['in_progress'] },
  { id: 'pending', title: 'Pending', statuses: ['pending_customer', 'pending_vendor'] },
  { id: 'resolved', title: 'Resolved', statuses: ['resolved'] },
] as const satisfies ReadonlyArray<{ id: string; title: string; statuses: readonly TicketStatus[] }>;

export type ColumnId = (typeof COLUMNS)[number]['id'];

/** Status a card takes when dropped on a column. */
export const DROP_STATUS: Record<ColumnId, TicketStatus> = {
  new: 'assigned',
  in_progress: 'in_progress',
  pending: 'pending_customer',
  resolved: 'resolved',
};

/**
 * Mirror of the server state machine, used only to give instant feedback.
 * The server remains the authority and re-checks every transition.
 */
export const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  new: ['assigned', 'cancelled'],
  assigned: ['in_progress', 'cancelled'],
  in_progress: ['assigned', 'pending_customer', 'pending_vendor', 'resolved', 'cancelled'],
  pending_customer: ['in_progress', 'resolved', 'cancelled'],
  pending_vendor: ['in_progress', 'cancelled'],
  resolved: ['in_progress', 'closed'],
  closed: [],
  cancelled: [],
};

export const STATUS_LABEL: Record<TicketStatus, string> = {
  new: 'New',
  assigned: 'Assigned',
  in_progress: 'In progress',
  pending_customer: 'Pending customer',
  pending_vendor: 'Pending vendor',
  resolved: 'Resolved',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

export function columnOf(status: TicketStatus): ColumnId | null {
  return COLUMNS.find((c) => (c.statuses as readonly TicketStatus[]).includes(status))?.id ?? null;
}

// ========== Auth types ==========

export interface User {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  roles: string[];
  groups: string[];
  avatarUrl?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface OidcLoginPayload {
  idToken: string;
}

export type UserRole = 'tenant_admin' | 'change_manager' | 'tier2_specialist' | 'tier1_agent' | 'end_user';

export interface Notification {
  id: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
  readAt?: string | null;
  ticketId?: string | null;
}

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  settings: Record<string, unknown>;
  createdAt: string;
}

// ========== Admin & operations types ==========

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  roles: string[];
  groups: string[];
  active: boolean;
  department: string | null;
  timezone: string;
  attributes: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  seq: string;
  actorId: string | null;
  actorName: string;
  entityType: string;
  entityId: string;
  action: string;
  changedFields: string[] | null;
  requestId: string | null;
  occurredAt: string;
}

export interface AuditListResponse {
  items: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface OutboxStats {
  pending: number;
  dead: number;
  published: number;
  oldest_pending: string | null;
}

export interface OutboxDeadEvent {
  id: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  dead_at: string;
}

export interface SlaPolicySummary {
  id: string;
  calendarId: string;
  metric: string;
  targetMinutes: number;
  warnThresholds: number[];
}

export interface CatalogItemSummary {
  id: string;
  name: string;
  description: string;
  categoryId: string | null;
  fulfillmentGroupId: string | null;
  active: boolean;
}

export interface ChainVerification {
  tenantId: string;
  ok: boolean;
  headHash?: string | null;
  brokenAt?: string;
  reason?: string;
}

export interface ArchiveEntry {
  seq: string;
  actor_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  changed_fields: string[] | null;
  request_id: string | null;
  occurred_at: string;
  prev_hash: string | null;
  row_hash: string;
}

export interface ArchiveManifest {
  tenantId: string;
  fromSeq: string;
  toSeq: string;
  entryCount: number;
  headHash: string | null;
  batchRoot: string;
  createdAt: string;
  verification: 'verified' | 'unverified';
  entries: ArchiveEntry[];
}

export interface SecretMetadata {
  key: string;
  version: number;
  createdAt: string;
  expiresAt?: string;
  rotationPolicy?: { ttl: string; renewBefore: string; maxVersions: number };
  labels?: Record<string, string>;
}

export interface PolicyDecision {
  allow: boolean;
  policyId?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface DrillDefinition {
  id: string;
  name: string;
  type: string;
  description: string;
  safety: {
    requireMaintenanceWindow: boolean;
    requireConfirmation: boolean;
    maxDurationMs: number;
    allowedEnvironments: string[];
  };
  successCriteria: { rtoMs: number; rpoMs: number; healthChecks: string[] };
}

export interface DrillExecution {
  id: string;
  definitionId: string;
  tenantId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  triggeredBy: string;
  environment: string;
  results: Array<{
    phase: string;
    startedAt: string;
    completedAt?: string;
    success: boolean;
    metrics: Record<string, number>;
    logs: string[];
    error?: string;
  }>;
  rtoAchievedMs?: number;
  rpoAchievedMs?: number;
  passed: boolean;
}

// ========== Escalation ==========

export interface TicketEscalation {
  current: {
    status: 'active' | 'acknowledged';
    level: number;
    nextStepAt: string | null;
    acknowledgedAt: string | null;
    acknowledgedBy: string | null;
    policyName: string;
    requireNote: boolean;
  } | null;
  history: Array<{
    id: string;
    kind: 'step' | 'manual' | 'reminder' | 'acknowledged' | 'finished';
    summary: string;
    note: string | null;
    at: string;
    /** Null when the system did it. */
    actor: string | null;
    recipients: string[];
  }>;
  /** Name of the group this ticket's group escalates to. */
  nextGroup: string | null;
}

export interface EscalationStep {
  when: { sla: number } | { unacknowledged: number };
  notify: string[];
  transfer?: boolean;
}

export interface EscalationPolicy {
  id: string;
  name: string;
  match: Record<string, unknown>;
  businessHours: boolean;
  requireNote: boolean;
  steps: EscalationStep[];
  fallback: string[];
  version: number;
}

export interface EscalationSettings {
  policies: EscalationPolicy[];
  groups: Array<{ id: string; name: string; tier: number; nextGroupId: string | null; members: number }>;
  staff: Array<{ id: string; name: string; roles: string[]; managerId: string | null }>;
  warnings: string[];
  slaPercents: number[];
  templates: Array<{ id: string; title: string; description: string }>;
}
