/**
 * Ticket deflection: suggest knowledge articles while a user types a request.
 *
 * Hybrid retrieval in one SQL statement: pgvector nearest neighbours and
 * PostgreSQL full-text search, merged with reciprocal rank fusion. Every query
 * runs inside a tenant transaction with the caller's roles set, so RLS decides
 * which articles are even candidates. A restricted article cannot be suggested
 * to someone who may not read it.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../sla/sla.service';

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface Caller {
  tenantId: string;
  userId: string;
  roles: string[];
}

export interface Suggestion {
  articleId: string;
  title: string;
  snippet: string;
  /** Cosine similarity of the best matching chunk, 0..1. Null for a text-only match. */
  similarity: number | null;
  score: number;
}

export interface DeflectionResult {
  /** Null when the query was too short or nothing cleared the threshold. */
  eventId: string | null;
  suggestions: Suggestion[];
}

export interface DeflectionOptions {
  minQueryLength: number;
  /** Candidates taken from each retriever before fusion. */
  candidates: number;
  limit: number;
  /** Below this similarity a vector-only hit is not shown. Tune per tenant. */
  minSimilarity: number;
  rrfK: number;
}

/** Staff may be offered internal articles; end users only public ones. */
const STAFF_ROLES = ['tier1_agent', 'tier2_specialist', 'change_manager', 'tenant_admin', 'agent', 'group_manager'];

const DEFAULTS: DeflectionOptions = { minQueryLength: 12, candidates: 40, limit: 3, minSimilarity: 0.72, rrfK: 60 };

export const toVectorLiteral = (v: number[]): string => `[${v.map((x) => Number(x).toFixed(6)).join(',')}]`;

const SEARCH_SQL = `
WITH vec AS (
  SELECT c.article_id, c.content, 1 - (c.embedding <=> $1::vector) AS similarity
    FROM kb_chunk c
    JOIN kb_article a ON a.tenant_id = c.tenant_id AND a.id = c.article_id
   WHERE c.tenant_id = current_setting('app.tenant_id')::uuid AND a.status = 'published' AND c.version = a.current_version
     AND (a.visibility = 'public' OR $7::boolean)
   ORDER BY c.embedding <=> $1::vector
   LIMIT $3
), vec_ranked AS (
  SELECT *, row_number() OVER (ORDER BY similarity DESC) AS rnk FROM vec
), lex AS (
  SELECT c.article_id, c.content, ts_rank_cd(c.tsv, q.query) AS rank
    FROM kb_chunk c
    JOIN kb_article a ON a.tenant_id = c.tenant_id AND a.id = c.article_id
   CROSS JOIN websearch_to_tsquery('english', $2) AS q(query)
   WHERE c.tenant_id = current_setting('app.tenant_id')::uuid AND a.status = 'published' AND c.version = a.current_version AND c.tsv @@ q.query
     AND (a.visibility = 'public' OR $7::boolean)
   ORDER BY rank DESC
   LIMIT $3
), lex_ranked AS (
  SELECT *, row_number() OVER (ORDER BY rank DESC) AS rnk FROM lex
), fused AS (
  SELECT article_id,
         sum(1.0 / ($4 + rnk)) AS score,
         max(similarity)       AS similarity,
         (array_agg(content ORDER BY rnk))[1] AS snippet
    FROM (
      SELECT article_id, content, similarity, rnk FROM vec_ranked
      UNION ALL
      SELECT article_id, content, NULL::float8, rnk FROM lex_ranked
    ) hits
   GROUP BY article_id
)
SELECT f.article_id AS "articleId", a.title, left(f.snippet, 280) AS snippet,
       f.similarity::float8 AS similarity, f.score::float8 AS score
  FROM fused f
  JOIN kb_article a ON a.tenant_id = current_setting('app.tenant_id')::uuid AND a.id = f.article_id
 WHERE f.similarity >= $5 OR f.similarity IS NULL
 ORDER BY f.score DESC
 LIMIT $6`;

export class DeflectionService {
  private readonly opts: DeflectionOptions;

  constructor(
    private readonly db: Db,
    private readonly embedder: Embedder,
    private readonly cache: Cache,
    opts: Partial<DeflectionOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  /**
   * Called by `GET /portal/deflect?q=...&session=...` as the user types
   * (debounced about 400 ms client-side, rate-limited per user server-side).
   */
  async suggest(caller: Caller, sessionId: string, rawQuery: string): Promise<DeflectionResult> {
    const query = rawQuery.replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (query.length < this.opts.minQueryLength) return { eventId: null, suggestions: [] };

    const embedding = await this.embedQuery(caller.tenantId, query);

    return this.db.withTenant(caller.tenantId, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true), set_config('app.roles', $2, true)`, [
        caller.userId,
        caller.roles.join(','),
      ]);
      // Keep scanning the shared HNSW graph until enough of this tenant's rows are found.
      await tx.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
      await tx.query(`SET LOCAL hnsw.ef_search = 80`);

      const suggestions = await tx.query<Suggestion>(SEARCH_SQL, [
        toVectorLiteral(embedding),
        query,
        this.opts.candidates,
        this.opts.rrfK,
        this.opts.minSimilarity,
        this.opts.limit,
        caller.roles.some((r) => STAFF_ROLES.includes(r)),
      ]);
      if (suggestions.length === 0) return { eventId: null, suggestions };

      // One analytics row per portal session: later keystrokes update it.
      const [event] = await tx.query<{ id: string }>(
        `INSERT INTO deflection_event (tenant_id, session_id, user_id, query_text, article_ids, top_similarity)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, session_id) DO UPDATE
           SET query_text = EXCLUDED.query_text, article_ids = EXCLUDED.article_ids,
               top_similarity = EXCLUDED.top_similarity
         RETURNING id`,
        [
          caller.tenantId,
          sessionId,
          caller.userId,
          query,
          suggestions.map((s) => s.articleId),
          Math.max(...suggestions.map((s) => s.similarity ?? 0)),
        ],
      );
      return { eventId: event.id, suggestions };
    });
  }

  /**
   * Outcomes only move forward: shown -> viewed -> solved | ticket_created.
   * `solved` is the user pressing "This answered my question"; `ticket_created`
   * is set by the ticket service when the same session submits anyway.
   */
  async recordOutcome(
    caller: Caller,
    sessionId: string,
    outcome: 'viewed' | 'solved' | 'ticket_created',
    ref: { articleId?: string; ticketId?: string } = {},
  ): Promise<void> {
    await this.db.withTenant(caller.tenantId, (tx) =>
      tx.query(
        `UPDATE deflection_event
            SET outcome = $3,
                clicked_article_id = COALESCE($4, clicked_article_id),
                ticket_id = COALESCE($5, ticket_id),
                resolved_at = CASE WHEN $3 IN ('solved', 'ticket_created') THEN now() ELSE resolved_at END
          WHERE tenant_id = current_setting('app.tenant_id')::uuid AND session_id = $1 AND user_id = $2
            AND array_position(ARRAY['shown','viewed','solved','ticket_created'], outcome)
              < array_position(ARRAY['shown','viewed','solved','ticket_created'], $3::text)
            AND outcome NOT IN ('solved', 'ticket_created')`,
        [sessionId, caller.userId, outcome, ref.articleId ?? null, ref.ticketId ?? null],
      ),
    );
  }

  /** Query embeddings are cached per tenant: users retype the same problems. */
  private async embedQuery(tenantId: string, query: string): Promise<number[]> {
    const key = `emb:${this.embedder.model}:${tenantId}:${createHash('sha256').update(query.toLowerCase()).digest('hex')}`;
    const hit = await this.cache.get(key);
    if (hit) return JSON.parse(hit) as number[];
    const [vector] = await this.embedder.embed([query]);
    if (!vector || vector.length !== this.embedder.dimensions) throw new Error('Embedding provider returned an unexpected vector');
    await this.cache.set(key, JSON.stringify(vector), 3600);
    return vector;
  }
}

/**
 * Deflection analytics for the KB dashboard.
 * Rate = sessions that ended "solved" / sessions that were shown suggestions.
 */
export const DEFLECTION_REPORT_SQL = `
WITH sessions AS (
  SELECT session_id,
         date_trunc('week', min(created_at)) AS week,
         bool_or(outcome = 'solved')         AS solved,
         bool_or(outcome = 'ticket_created') AS ticketed
    FROM deflection_event
   WHERE created_at >= now() - interval '90 days'
   GROUP BY session_id
)
SELECT week,
       count(*)                                   AS sessions_shown,
       count(*) FILTER (WHERE solved AND NOT ticketed) AS deflected,
       round(100.0 * count(*) FILTER (WHERE solved AND NOT ticketed) / NULLIF(count(*), 0), 1) AS deflection_rate_pct
  FROM sessions
 GROUP BY week
 ORDER BY week`;
