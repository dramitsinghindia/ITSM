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
