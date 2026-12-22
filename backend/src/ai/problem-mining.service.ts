/**
 * ITSM Phase 3 — Strategic: Automated incident-to-problem mining.
 *
 * Clusters recurring monitoring incidents (channel = 'monitoring') and proposes
 * Problem records linked to shared Configuration Items. Runs as a background job
 * (scheduled via the `ai` queue) and on-demand via API.
 *
 * Algorithm:
 *  1. Fetch open monitoring incidents with embeddings from the last N days.
 *  2. Group incidents by shared CI (config_item) — a cluster is any set of
 *     incidents that share at least one CI.
 *  3. Refine clusters by text/embedding similarity within each CI group.
 *  4. For clusters above the size threshold, create a Problem ticket and link
 *     each member incident via ticket_link (caused_by).
 *  5. Emit outbox events so automation rules / notifications can page owners.
 *
 * All queries are tenant-scoped via app.tenant_id() RLS, so a cluster can never
 * span tenants.
 */

import type { Db, Tx } from '../sla/sla.service';
import { toVectorLiteral } from './deflection.service';

export interface ProblemMiningSettings {
  /** Look back this many days for monitoring incidents. */
  lookbackDays: number;
  /** Minimum cluster size before a Problem is proposed. */
  minClusterSize: number;
  /** Minimum text similarity within a cluster (0..1). */
  minTextSimilarity: number;
  /** Only create problems for incidents sharing at least this many CIs. */
  minSharedCis: number;
}

export const DEFAULT_PROBLEM_MINING: ProblemMiningSettings = {
  lookbackDays: 7,
  minClusterSize: 3,
  minTextSimilarity: 0.5,
  minSharedCis: 1,
};

export interface ClusterMember {
  id: string;
  number: string;
  title: string;
  description: string;
  ciIds: string[];
  createdAtMs: number;
  embedding?: number[];
}

export interface ProposedProblem {
  problemId: string;
  problemNumber: string;
  clusterSize: number;
  sharedCis: string[];
  incidentIds: string[];
  incidentNumbers: string[];
  suggestedTitle: string;
  reason: string;
}

function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function textTokens(text: string): Set<string> {
  return new Set(
    text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 2),
  );
}

function jaccard(a: string, b: string): number {
  const ta = textTokens(a), tb = textTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/**
 * Service for automated incident-to-problem mining.
 */
export class ProblemMiningService {
  constructor(private readonly db: Db) {}

  /**
   * Main entry point: scan a tenant for monitoring-incident clusters and
   * create Problem tickets for any cluster meeting the threshold.
   */
  async mineProblems(
    tenantId: string,
    settings: ProblemMiningSettings = DEFAULT_PROBLEM_MINING,
  ): Promise<{ clustersFound: number; problemsCreated: ProposedProblem[]; skipped: string[] }> {
    return this.db.withTenant(tenantId, async (tx) => {
      // One mining run at a time per tenant.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('problem_mining:' || $1, 0))`, [tenantId]);

      const members = await this.fetchMonitoringIncidents(tx, settings.lookbackDays);
      if (members.length === 0) return { clustersFound: 0, problemsCreated: [], skipped: [] };

      const clusters = this.buildClusters(members, settings);
      const problemsCreated: ProposedProblem[] = [];
      const skipped: string[] = [];

      for (const cluster of clusters) {
        if (cluster.size < settings.minClusterSize) {
          skipped.push(`cluster ${cluster.reason}: size ${cluster.size} < ${settings.minClusterSize}`);
          continue;
        }

        // Check if a problem already exists for this exact set of incidents / shared CIs.
        const existing = await this.findExistingProblem(tx, tenantId, cluster.incidentIds);
        if (existing) {
          skipped.push(`cluster ${cluster.reason}: problem ${existing} already exists`);
          continue;
        }

        const problem = await this.createProblem(tx, tenantId, cluster, settings);
        problemsCreated.push(problem);
      }

      return {
        clustersFound: clusters.length,
        problemsCreated,
        skipped,
      };
    });
  }

  /**
   * Fetch open monitoring incidents with embeddings, ticket_ci links, and CI IDs.
   */
  private async fetchMonitoringIncidents(tx: Tx, lookbackDays: number): Promise<ClusterMember[]> {
    const rows = await tx.query<{
      id: string; number: string; title: string; description: string;
      ciIds: string[]; created_at: string; embedding: string | null;
    }>(`
      WITH incident_ci AS (
        SELECT t.id, t.number, t.title, t.description, t.created_at, t.embedding,
               COALESCE(array_agg(DISTINCT tc.ci_id) FILTER (WHERE tc.ci_id IS NOT NULL), '{}') AS "ciIds"
        FROM ticket t
        LEFT JOIN ticket_ci tc ON tc.tenant_id = t.tenant_id AND tc.ticket_id = t.id
        WHERE t.tenant_id = current_setting('app.tenant_id')::uuid
          AND t.channel = 'monitoring'
          AND t.type = 'incident'
          AND t.status NOT IN ('resolved', 'closed', 'cancelled')
          AND t.created_at >= now() - make_interval(days => $1)
        GROUP BY t.id, t.number, t.title, t.description, t.created_at, t.embedding
      )
      SELECT id, number, title, description, "ciIds", created_at, embedding
      FROM incident_ci
      ORDER BY created_at DESC
    `, [lookbackDays]);

    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      description: r.description ?? '',
      ciIds: (r.ciIds ?? []).map(String),
      createdAtMs: new Date(r.created_at).getTime(),
      embedding: r.embedding ? JSON.parse(r.embedding as string) : undefined,
    }));
  }

  /**
   * Build clusters: group incidents that share at least one CI, then refine
   * by text similarity within each CI group.
   */
  private buildClusters(
    members: ClusterMember[],
    settings: ProblemMiningSettings,
  ): Array<{
    incidentIds: string[];
    incidentNumbers: string[];
    ciIds: string[];
    sharedCis: string[];
    reason: string;
    size: number;
  }> {
    // Group by each CI — an incident can belong to multiple CI groups.
    const ciToIncidents = new Map<string, ClusterMember[]>();
    for (const m of members) {
      for (const ciId of m.ciIds) {
        if (!ciToIncidents.has(ciId)) ciToIncidents.set(ciId, []);
        ciToIncidents.get(ciId)!.push(m);
      }
    }

    // Build clusters per CI: incidents sharing that CI and meeting text similarity.
    const clusters: Array<{
      incidentIds: string[];
      incidentNumbers: string[];
      ciIds: string[];
      sharedCis: string[];
      reason: string;
      size: number;
    }> = [];

    for (const [ciId, ciMembers] of ciToIncidents) {
      if (ciMembers.length < settings.minClusterSize) continue;

      // Sort by recency, greedily form a cluster of similar incidents.
      const sorted = [...ciMembers].sort((a, b) => b.createdAtMs - a.createdAtMs);
      const cluster: ClusterMember[] = [sorted[0]];

      for (let i = 1; i < sorted.length; i++) {
        const candidate = sorted[i];
        // Candidate must be text-similar to at least one member already in cluster.
        const similarToCluster = cluster.some((m) => {
          if (m.embedding && candidate.embedding) return cosine(m.embedding, candidate.embedding) >= settings.minTextSimilarity;
          return jaccard(m.title + ' ' + m.description, candidate.title + ' ' + candidate.description) >= settings.minTextSimilarity;
        });
        if (similarToCluster) cluster.push(candidate);
      }

      if (cluster.length >= settings.minClusterSize) {
        const allCis = new Set<string>();
        for (const m of cluster) for (const c of m.ciIds) allCis.add(c);
        clusters.push({
          incidentIds: cluster.map((m) => m.id),
          incidentNumbers: cluster.map((m) => m.number),
          ciIds: [...allCis],
          sharedCis: [ciId],
          reason: `CI ${ciId}: ${cluster.length} similar monitoring incidents`,
          size: cluster.length,
        });
      }
    }

    // Deduplicate: if two clusters share most incidents, keep the larger one.
    clusters.sort((a, b) => b.size - a.size);
    const deduped: typeof clusters = [];
    for (const c of clusters) {
      const overlap = deduped.some((d) => {
        const shared = d.incidentIds.filter((id) => c.incidentIds.includes(id)).length;
        return shared / Math.min(d.size, c.size) >= 0.6;
      });
      if (!overlap) deduped.push(c);
    }

    return deduped;
  }

  /**
   * Check whether a Problem already exists linking these incidents.
   */
  private async findExistingProblem(tx: Tx, tenantId: string, incidentIds: string[]): Promise<string | null> {
    const [row] = await tx.query<{ id: string }>(
      // Incidents are linked to the problem as from_ticket_id -> caused_by -> problem.
      `SELECT p.ticket_id AS id
         FROM problem_detail p
         JOIN ticket_link l ON l.tenant_id = p.tenant_id AND l.to_ticket_id = p.ticket_id AND l.link_type = 'caused_by'
        WHERE p.tenant_id = current_setting('app.tenant_id')::uuid
          AND l.from_ticket_id = ANY($1::uuid[])
          AND l.from_ticket_id <> l.to_ticket_id
        LIMIT 1`,
      [incidentIds],
    );
    return row?.id ?? null;
  }

  /**
   * Create a Problem ticket and link each member incident via ticket_link (caused_by).
   */
  private async createProblem(
    tx: Tx,
    tenantId: string,
    cluster: {
      incidentIds: string[];
      incidentNumbers: string[];
      ciIds: string[];
      sharedCis: string[];
      reason: string;
      size: number;
    },
    settings: ProblemMiningSettings,
  ): Promise<ProposedProblem> {
    const [system] = await tx.query<{ id: string }>(
      `SELECT id FROM app_user WHERE tenant_id = current_setting('app.tenant_id')::uuid AND attributes ->> 'kind' = 'system' LIMIT 1`,
    );
    let requesterId = system?.id;
    if (!requesterId) {
      // Fall back to an active admin/user if the tenant has no dedicated system principal.
      const [fallback] = await tx.query<{ id: string }>(
        `SELECT id FROM app_user
          WHERE tenant_id = current_setting('app.tenant_id')::uuid AND active = true
          ORDER BY (roles @> ARRAY['tenant_admin']::user_role[]) DESC, created_at
          LIMIT 1`,
      );
      requesterId = fallback?.id;
    }
    if (!requesterId) throw new Error('No active user available to own the mined problem');

    // Use the most common category / group among incidents as a hint.
    const mostCommon = <T,>(values: Array<T | null>): T | null => {
      const counts = new Map<T, number>();
      for (const v of values) if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    };

    // Fetch categories/groups of member incidents for hints.
    const hints = await tx.query<{ category: string | null; assignment_group_id: string | null }>(
      `SELECT category, assignment_group_id FROM ticket WHERE id = ANY($1::uuid[])`,
      [cluster.incidentIds],
    );
    const category = mostCommon(hints.map((h) => h.category));
    const groupId = mostCommon(hints.map((h) => h.assignment_group_id));

    const suggestedTitle = `Recurring monitoring incidents affecting ${cluster.sharedCis.join(', ')}`;
    const reason = `${cluster.size} monitoring incidents share CI(s) ${cluster.sharedCis.join(', ')} — likely common root cause.`;

    const [problem] = await tx.query<{ id: string; number: string }>(
      `INSERT INTO ticket (tenant_id, type, status, title, description, category, impact, urgency,
                           requester_id, assignment_group_id, is_major, channel)
       VALUES ($1, 'problem', 'investigating', $2, $3, $4, 2, 2, $5, $6::uuid, false, 'api')
       RETURNING id, number`,
      [tenantId, suggestedTitle, reason, category ?? null, requesterId ?? null, groupId ?? null],
    );

    await tx.query(`INSERT INTO problem_detail (tenant_id, ticket_id) VALUES ($1, $2)`, [tenantId, problem.id]);

    // Link each incident to the problem as caused_by.
    await tx.query(
      `INSERT INTO ticket_link (tenant_id, from_ticket_id, to_ticket_id, link_type)
       SELECT $1, unnest($2::uuid[]), $3, 'caused_by'
       ON CONFLICT (tenant_id, from_ticket_id, to_ticket_id, link_type) DO NOTHING`,
      [tenantId, cluster.incidentIds, problem.id],
    );

    // Link problem to shared CIs via ticket_ci (role = cause).
    if (cluster.ciIds.length > 0) {
      await tx.query(
        `INSERT INTO ticket_ci (tenant_id, ticket_id, ci_id, role)
         SELECT $1, $2, unnest($3::uuid[]), 'cause'
         ON CONFLICT (tenant_id, ticket_id, ci_id) DO NOTHING`,
        [tenantId, problem.id, cluster.ciIds],
      );
    }

    // Emit outbox event so automation rules can notify the problem manager.
    await tx.query(
      `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
       VALUES ($1, 'problem.mined', 'ticket', $2, $3)`,
      [tenantId, problem.id, JSON.stringify({
        problemNumber: problem.number,
        clusterSize: cluster.size,
        sharedCis: cluster.sharedCis,
        incidentNumbers: cluster.incidentNumbers,
        automatic: true,
      })],
    );

    return {
      problemId: problem.id,
      problemNumber: problem.number,
      clusterSize: cluster.size,
      sharedCis: cluster.sharedCis,
      incidentIds: cluster.incidentIds,
      incidentNumbers: cluster.incidentNumbers,
      suggestedTitle,
      reason,
    };
  }
}
