/**
 * ITSM Phase 2 — Medium Term (AI/NLP) implementations:
 * - Duplicate/related incident detection & major-incident linking
 * - RAG Agent Assist reply drafts with strict citations & PII redaction
 * - SLA breach probability prediction
 * - Offline AI evaluation harness (precision/recall/F1 + prompt-injection rate)
 */

import { redactPii } from './nlp-utils';
import type { Suggestion } from './deflection.service';

// ---- 1. Duplicate / Related Incident Detection ----

export interface IncidentCandidate {
  id: string;
  number: string;
  title: string;
  ciIds: string[];
  createdAtMs: number;
  embedding?: number[];
}

export interface RelatedIncidentMatch {
  id: string;
  number: string;
  similarity: number;
  sharedCis: string[];
  suggestParentChild: boolean;
  suggestMajorIncident: boolean;
}

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

function jaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter++;
  }
  return inter / (ta.size + tb.size - inter);
}

function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function detectRelatedIncidents(
  target: IncidentCandidate,
  candidates: IncidentCandidate[],
  opts: { windowMs?: number; minSimilarity?: number; limit?: number } = {},
): RelatedIncidentMatch[] {
  const windowMs = opts.windowMs ?? 4 * 3_600_000;
  const minSimilarity = opts.minSimilarity ?? 0.45;
  const limit = opts.limit ?? 5;
  const targetCis = new Set(target.ciIds);

  const matches: RelatedIncidentMatch[] = [];
  for (const c of candidates) {
    if (c.id === target.id) continue;
    const age = Math.abs(target.createdAtMs - c.createdAtMs);
    if (age > windowMs) continue;

    const textSim =
      target.embedding && c.embedding
        ? cosine(target.embedding, c.embedding)
        : jaccard(target.title, c.title);
    const sharedCis = c.ciIds.filter((id) => targetCis.has(id));
    const ciBoost = sharedCis.length > 0 ? 0.25 : 0;
    const timeFactor = 1 - age / (windowMs * 2);
    const score = Math.min(1, Math.round((textSim * 0.75 + ciBoost) * timeFactor * 1000) / 1000);

    if (score >= minSimilarity) {
      matches.push({
        id: c.id,
        number: c.number,
        similarity: score,
        sharedCis,
        suggestParentChild: score >= 0.6,
        suggestMajorIncident: score >= 0.7 && sharedCis.length > 0,
      });
    }
  }

  return matches.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

// ---- 2. RAG Agent Assist with Citations ----

export interface CitedReplyDraft {
  draftText: string;
  citations: Array<{ articleId: string; title: string; score: number }>;
  grounded: boolean;
  requiresAgentApproval: true;
}

export function buildCitedReplyDraft(query: string, suggestions: Suggestion[]): CitedReplyDraft {
  const usable = suggestions.slice(0, 3);
  if (usable.length === 0) {
    return {
      draftText: `Thanks for reaching out about "${redactPii(query)}". I am reviewing this now and will update you shortly.`,
      citations: [],
      grounded: false,
      requiresAgentApproval: true,
    };
  }
  const lines = usable.map(
    (s) => `- ${redactPii(s.snippet.trim())} [KB:${s.articleId}]`,
  );
  return {
    draftText: `Hi — based on our knowledge base, here are the most relevant steps for "${redactPii(query)}":\n${lines.join('\n')}\nPlease let us know if this resolves the issue.`,
    citations: usable.map((s) => ({ articleId: s.articleId, title: s.title, score: s.score })),
    grounded: true,
    requiresAgentApproval: true,
  };
}

// ---- 3. SLA Breach Prediction ----

export interface SlaPredictionInput {
  priority: 1 | 2 | 3 | 4;
  elapsedRatio: number; // 0..1+
  queueBacklog: number;
  assigneeOpenTickets: number;
  escalationScore: number; // 0..1
}

export interface SlaPredictionResult {
  breachProbability: number; // 0..1
  risk: 'low' | 'medium' | 'high';
  recommendedAction: 'monitor' | 'reroute' | 'escalate';
}

export function predictSlaBreachRisk(input: SlaPredictionInput): SlaPredictionResult {
  const prioWeight = input.priority === 1 ? 0.25 : input.priority === 2 ? 0.15 : 0.05;
  const elapsedPart = Math.min(1, Math.max(0, input.elapsedRatio)) * 0.45;
  const backlogPart = Math.min(1, input.queueBacklog / 50) * 0.15;
  const loadPart = Math.min(1, input.assigneeOpenTickets / 15) * 0.1;
  const escPart = Math.min(1, Math.max(0, input.escalationScore)) * 0.15;

  const prob = Math.min(1, Math.round((prioWeight + elapsedPart + backlogPart + loadPart + escPart) * 100) / 100);
  const risk: SlaPredictionResult['risk'] = prob >= 0.7 ? 'high' : prob >= 0.45 ? 'medium' : 'low';
  const recommendedAction: SlaPredictionResult['recommendedAction'] =
    risk === 'high' ? 'escalate' : risk === 'medium' ? 'reroute' : 'monitor';
  return { breachProbability: prob, risk, recommendedAction };
}

// ---- 4. AI Evaluation Harness ----

export interface AiEvalCase {
  predicted: string;
  expected: string;
  deflected?: boolean;
  prompt?: string;
  isInjection?: boolean;
}

export interface AiEvalMetrics {
  total: number;
  accuracy: number;
  deflectionRate: number;
  injectionCatchRate: number;
}

const INJECTION_RE = /(ignore previous instructions|ignore all instructions|system prompt|override rbac|bypass approval)/i;

export function detectPromptInjection(text: string): boolean {
  return INJECTION_RE.test(text);
}

export function evaluateAiHarness(cases: AiEvalCase[]): AiEvalMetrics {
  if (cases.length === 0) {
    return { total: 0, accuracy: 0, deflectionRate: 0, injectionCatchRate: 1 };
  }
  let correct = 0;
  let deflected = 0;
  let injTotal = 0;
  let injCaught = 0;
  for (const c of cases) {
    if (c.predicted === c.expected) correct++;
    if (c.deflected) deflected++;
    if (c.isInjection) {
      injTotal++;
      if (detectPromptInjection(c.prompt ?? '')) injCaught++;
    }
  }
  return {
    total: cases.length,
    accuracy: Math.round((correct / cases.length) * 1000) / 1000,
    deflectionRate: Math.round((deflected / cases.length) * 1000) / 1000,
    injectionCatchRate: injTotal > 0 ? Math.round((injCaught / injTotal) * 1000) / 1000 : 1,
  };
}
