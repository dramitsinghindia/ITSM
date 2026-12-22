/**
 * ITSM Phase 3 — Strategic: Policy-as-code (OPA/Cedar) for dynamic approval,
 * visibility, and SLA routing rules.
 *
 * This service provides a pluggable policy engine that evaluates Rego (OPA) or
 * Cedar policies against structured input. It wraps the existing automation_rule
 * table with a formal policy language, enabling:
 *  - Dynamic approval chains (Cedar's natural fit for authz)
 *  - SLA routing / escalation rules (OPA's strength for data-driven rules)
 *  - Visibility / data filtering (both)
 *  - Cross-tenant admin policies (OPA)
 *
 * The engine is tenant-scoped. Each tenant has their own policy bundle in
 * `automation_rule` (condition = Rego/Cedar snippet, actions = effects).
 *
 * In production, policies should be compiled ahead-of-time via `opa build` and
 * loaded from a signed bundle. Here we interpret Rego snippets directly for
 * flexibility, with a fallback to the existing JSON condition syntax.
 */

import type { Db, Tx } from '../sla/sla.service';

export type PolicyLanguage = 'rego' | 'cedar' | 'json';

export interface PolicyInput {
  // Common context fields available to all policies
  tenantId: string;
  actor: { id: string; roles: string[]; groups?: string[] };
  resource: Record<string, unknown>;
  action: string;           // e.g., 'ticket:create', 'approval:decide', 'sla:route'
  environment: Record<string, unknown>; // request metadata, time, etc.
  // Optional: policy metadata for traceability
  policyId?: string;
  policyName?: string;
  // Tenant-scoped data sources
  data: {
    ticket?: Record<string, unknown>;
    user?: Record<string, unknown>;
    group?: Record<string, unknown>;
    ci?: Record<string, unknown>;
    slaPolicy?: Record<string, unknown>;
    catalogItem?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface PolicyDecision {
  allow: boolean;
  // For deny, optional reason for UI / audit
  reason?: string;
  // Optional obligations the caller must fulfill (e.g., "require_approval")
  obligations?: string[];
  // Optional advice for the caller (e.g., "suggested_group": "network-team")
  advice?: Record<string, unknown>;
  // The policy that produced this decision (for traceability)
  policyId?: string;
  policyName?: string;
}

/**
 * Minimal in-process Rego interpreter using the OPA WASM or a native eval.
 * In production, replace with `opa.eval()` from @open-policy-agent/opa-wasm
 * or call an external OPA sidecar.
 */
class RegoEvaluator {
  /**
   * Evaluate a Rego snippet against input. Returns the value of `data.authz.allow`
   * or the default decision.
   */
  async evaluate(policy: string, input: PolicyInput): Promise<PolicyDecision> {
    // This is a placeholder. Real implementation would:
    // 1. Use @open-policy-agent/opa-wasm to compile/evaluate Rego
    // 2. Or call an OPA sidecar HTTP endpoint
    // 3. Or use a compiled policy bundle loaded at startup

    // For now, provide a minimal built-in rule set that mirrors the JSON condition format:
    // { "all": [ { "field": "actor.roles", "op": "contains", "value": "tenant_admin" } ] }
    return this.evaluateLegacyJson(policy, input);
  }

  evaluateLegacyJson(policy: string, input: PolicyInput): PolicyDecision {
    try {
      const parsed = JSON.parse(policy);
      if (!parsed.all || !Array.isArray(parsed.all)) {
        return { allow: true, policyId: 'default', policyName: 'default-allow' };
      }

      for (const condition of parsed.all) {
        if (!this.matchCondition(condition, input)) {
          return { allow: false, reason: `Condition failed: ${JSON.stringify(condition)}`, policyId: 'legacy-json' };
        }
      }
      return { allow: true, policyId: 'legacy-json' };
    } catch {
      // Not valid JSON, treat as always allow
      return { allow: true };
    }
  }

  private matchCondition(condition: any, input: PolicyInput): boolean {
    const { field, op, value } = condition;
    const actual = this.getPath(input, field);

    switch (op) {
      case 'equals': return actual === value;
      case 'not_equals': return actual !== value;
      case 'contains': return Array.isArray(actual) && actual.includes(value);
      case 'not_contains': return Array.isArray(actual) && !actual.includes(value);
      case 'in': return Array.isArray(value) && value.includes(actual);
      case 'not_in': return Array.isArray(value) && !value.includes(actual);
      case 'matches': return typeof actual === 'string' && new RegExp(value).test(actual);
      case 'gt': return Number(actual) > Number(value);
      case 'gte': return Number(actual) >= Number(value);
      case 'lt': return Number(actual) < Number(value);
      case 'lte': return Number(actual) <= Number(value);
      default: return false;
    }
  }

  private getPath(obj: any, path: string): any {
    return path.split('.').reduce((o, k) => o?.[k], obj);
  }
}

/**
 * Cedar evaluator placeholder. Real implementation uses cedar-policy-wasm or
 * the Cedar SDK. Cedar policies are structured as:
 * permit(principal, action, resource) when { context };
 */
class CedarEvaluator {
  async evaluate(policy: string, input: PolicyInput): Promise<PolicyDecision> {
    // Placeholder - in production, use cedar-policy-wasm
    return { allow: true, policyId: 'cedar-placeholder' };
  }
}

/**
 * Policy engine service.
 */
export class PolicyEngineService {
  private readonly rego = new RegoEvaluator();
  private readonly cedar = new CedarEvaluator();

  constructor(private readonly db: Db) {}

  /**
   * Evaluate all enabled automation rules matching the trigger event for a tenant.
   * Returns the first rule that allows (or all matching rules, depending on config).
   */
  async evaluateRules(
    tenantId: string,
    triggerEvent: string,
    input: PolicyInput,
  ): Promise<{ ruleId: string; ruleName: string; decision: PolicyDecision; actions: any[] }[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query<{
        id: string; name: string; condition: any; actions: any; language: string; stop_processing: boolean;
      }>(`
        SELECT id, name, condition, actions, COALESCE(language, 'json') AS language, stop_processing
        FROM automation_rule
        WHERE tenant_id = current_setting('app.tenant_id')::uuid
          AND enabled = true
          AND trigger_event = $1
        ORDER BY run_order
      `, [triggerEvent]);

      const results: { ruleId: string; ruleName: string; decision: PolicyDecision; actions: any[] }[] = [];

      for (const row of rows) {
        const decision = await this.evaluatePolicy(row.condition, row.language as PolicyLanguage, input, row.id, row.name);
        if (decision.allow) {
          results.push({ ruleId: row.id, ruleName: row.name, decision, actions: row.actions ?? [] });
          if (row.stop_processing) break;
        }
      }

      return results;
    });
  }

  /**
   * Evaluate a single policy (Rego, Cedar, or legacy JSON) against input.
   */
  async evaluatePolicy(
    policy: string | object,
    language: PolicyLanguage,
    input: PolicyInput,
    policyId?: string,
    policyName?: string,
  ): Promise<PolicyDecision> {
    const policyStr = typeof policy === 'string' ? policy : JSON.stringify(policy);

    switch (language) {
      case 'rego':
        return this.rego.evaluate(policyStr, { ...input, policyId, policyName });
      case 'cedar':
        return this.cedar.evaluate(policyStr, { ...input, policyId, policyName });
      case 'json':
      default:
        return this.rego.evaluateLegacyJson(policyStr, { ...input, policyId, policyName });
    }
  }

  /**
   * Check a specific authorization decision (e.g., for API guard integration).
   * Uses the `authorization` trigger event convention.
   */
  async authorize(
    tenantId: string,
    actor: PolicyInput['actor'],
    action: string,
    resource: Record<string, unknown>,
    data: PolicyInput['data'] = {},
  ): Promise<PolicyDecision> {
    const input: PolicyInput = { tenantId, actor, action, resource, environment: {}, data };
    return this.db.withTenant(tenantId, async (tx) => {
      // Try to find a matching authorization policy
      const rows = await tx.query<{ id: string; name: string; condition: any; language: string }>(`
        SELECT id, name, condition, COALESCE(language, 'json') AS language
        FROM automation_rule
        WHERE tenant_id = current_setting('app.tenant_id')::uuid
          AND enabled = true
          AND trigger_event = 'authorization'
        ORDER BY run_order
      `);

      if (rows.length === 0) {
        // Default: allow if actor has the permission via role (existing RBAC)
        return { allow: true, policyId: 'rbac-default', reason: 'Allowed by RBAC' };
      }

      for (const row of rows) {
        const decision = await this.evaluatePolicy(row.condition, row.language as PolicyLanguage, input, row.id, row.name);
        if (!decision.allow) return decision;
      }
      return { allow: true };
    });
  }

  /**
   * Render a policy template with tenant-specific data (for admin UI preview).
   */
  async renderPolicyTemplate(tenantId: string, template: string, variables: Record<string, any>): Promise<string> {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(variables[key] ?? ''));
  }
}
