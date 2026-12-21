/**
 * Pure, deterministic NLP utilities for ITSM Phase 2:
 * - PII/secret redaction prior to KB drafting or outbound LLM prompts
 * - Escalation & urgency sentiment scoring
 * - Role-safe ticket thread summarization (public vs. internal work notes)
 * - Closed-loop Knowledge Base article drafting for human review
 */

export interface EscalationAssessment {
  score: number; // 0..1
  level: 'low' | 'medium' | 'high';
  signals: string[];
}

export interface ThreadComment {
  author: string;
  body: string;
  visibility: 'public' | 'internal';
  createdAt?: string;
}

export interface TicketSummary {
  bullets: string[];
  audience: 'public' | 'internal';
  includedComments: number;
  omittedInternalComments: number;
}

export interface KbArticleDraft {
  title: string;
  symptoms: string;
  resolution: string;
  tags: string[];
  status: 'draft';
  requiresHumanReview: true;
}

const RE_EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const RE_BEARER = /Bearer\s+[A-Za-z0-9._\-+=]+/gi;
const RE_SECRET_KV = /\b(api[_-]?key|token|password|secret)\s*[:=]\s*[^\s,;]+/gi;
const RE_IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const RE_PHONE = /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;

export function redactPii(text: string): string {
  return text
    .replace(RE_BEARER, 'Bearer [REDACTED_TOKEN]')
    .replace(RE_SECRET_KV, '$1=[REDACTED]')
    .replace(RE_EMAIL, '[REDACTED_EMAIL]')
    .replace(RE_IPV4, '[REDACTED_IP]')
    .replace(RE_PHONE, '[REDACTED_PHONE]');
}

const ESCALATION_RULES: Array<{ label: string; pattern: RegExp; weight: number }> = [
  { label: 'production_outage', pattern: /\b(production down|prod outage|service down|system outage|all users)\b/i, weight: 0.45 },
  { label: 'executive_escalation', pattern: /\b(ceo|cto|vp|executive|board|legal)\b/i, weight: 0.35 },
  { label: 'sla_pressure', pattern: /\b(sla breach|breaching|overdue|escalat(e|ing|ion))\b/i, weight: 0.25 },
  { label: 'frustration', pattern: /\b(unacceptable|frustrat(ed|ing)|still broken|repeatedly|no response)\b/i, weight: 0.25 },
  { label: 'urgency', pattern: /\b(urgent|critical|asap|immediately|blocked|blocking)\b/i, weight: 0.2 },
];

export function analyzeEscalationRisk(text: string): EscalationAssessment {
  const signals: string[] = [];
  let score = 0;
  for (const rule of ESCALATION_RULES) {
    if (rule.pattern.test(text)) {
      signals.push(rule.label);
      score += rule.weight;
    }
  }
  const capped = Math.min(1, Math.round(score * 100) / 100);
  const level: EscalationAssessment['level'] = capped >= 0.6 ? 'high' : capped >= 0.3 ? 'medium' : 'low';
  return { score: capped, level, signals };
}

function truncate(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function summarizeThread(input: {
  ticketNumber: string;
  title: string;
  status: string;
  comments: ThreadComment[];
  audience: 'public' | 'internal';
}): TicketSummary {
  const visible = input.comments.filter((c) => input.audience === 'internal' || c.visibility === 'public');
  const omittedInternalComments = input.comments.length - visible.length;
  const bullets: string[] = [
    `[${input.ticketNumber}] ${truncate(redactPii(input.title), 120)} (status: ${input.status}).`,
  ];

  if (visible.length === 0) {
    bullets.push('No comments available for this audience.');
  } else {
    const first = visible[0];
    bullets.push(`Initial note (${first.author}): ${truncate(redactPii(first.body), 160)}`);
    if (visible.length > 1) {
      const latest = visible[visible.length - 1];
      bullets.push(`Latest update (${latest.author}): ${truncate(redactPii(latest.body), 160)}`);
    }
  }

  return {
    bullets,
    audience: input.audience,
    includedComments: visible.length,
    omittedInternalComments,
  };
}

export function draftKnowledgeArticle(input: {
  title: string;
  description: string;
  resolutionNote: string;
  category?: string | null;
  tags?: string[];
}): KbArticleDraft {
  const cleanTags = new Set<string>();
  if (input.category) cleanTags.add(input.category.toLowerCase());
  for (const t of input.tags ?? []) {
    if (t.trim()) cleanTags.add(t.trim().toLowerCase());
  }
  return {
    title: truncate(redactPii(input.title), 120),
    symptoms: redactPii(input.description.trim()),
    resolution: redactPii(input.resolutionNote.trim()),
    tags: Array.from(cleanTags).sort(),
    status: 'draft',
    requiresHumanReview: true,
  };
}
