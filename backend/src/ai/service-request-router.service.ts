/**
 * ITSM Phase 3 — Strategic: Natural-language Service Request automation router.
 *
 * Converts free-text employee requests ("I need a new laptop", "Reset my VPN
 * password") into structured service requests:
 *  1. Parse the request text for intent + entity mentions (CI names, services).
 *  2. Match against the tenant's active catalog_items whose form_schema accepts
 *     the extracted parameters.
 *  3. Validate extracted CMDB references (config_item) exist in this tenant.
 *  4. Create a type='request' ticket with form_data in request_detail.
 *  5. Seed pending approval rows per catalog_item.approval_chain.
 *  6. Emit an outbox event ('service_request.ready') so ITOM dispatch can run.
 *
 * Everything is tenant-scoped via app.tenant_id() RLS, so a request can never
 * leak across tenants.
 */

import type { Db, Tx } from '../sla/sla.service';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

export interface RouterMatch {
  catalogItemId: string;
  catalogItemName: string;
  categoryId: string | null;
  formSchema: Record<string, unknown>;
  uiSchema: Record<string, unknown>;
  approvalChain: Array<{ stage: number; role: string; when?: Record<string, unknown> }>;
  fulfillmentGroupId: string | null;
  confidence: number;
  matchedKeywords: string[];
}

export interface RouterParams {
  ciIds?: string[];
  ciNames?: string[];
  serviceNames?: string[];
  action?: string;
  urgency?: 1 | 2 | 3;
  impact?: 1 | 2 | 3;
  [key: string]: unknown;
}

export interface RouterResult {
  ticketId: string;
  ticketNumber: string;
  catalogItemId: string;
  formData: Record<string, unknown>;
  schemaVersion: number;
  approvals: Array<{ id: string; stage: number; approverRole: string; decision: string }>;
  matched: RouterMatch;
}

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

/**
 * Deterministic keyword-based intent extractor. When an LLM is configured this
 * can be replaced with an LLM call; the rules below keep the router fully
 * offline and deterministic.
 */
function extractParams(text: string): { params: RouterParams; keywords: string[] } {
  const t = text.toLowerCase();
  const params: RouterParams = {};
  const keywords: string[] = [];

  // Common CI / service mentions.
  const ciHints = [
    'vpn', 'laptop', 'desktop', 'monitor', 'printer', 'wifi', 'email', 'mailbox',
    'database', 'db', 'api', 'ci-api', 'ci-web', 'ci-db', 'redis', 'aws', 'azure',
    'salesforce', 'jira', 'confluence', 'slack', 'teams', 'active directory', 'ad',
    'okta', 'ldap', 'dns', 'dhcp', 'ssh', 'rdp', 'sharepoint', 'onedrive',
  ];
  for (const hint of ciHints) {
    if (t.includes(hint)) {
      keywords.push(hint);
      (params.ciNames ??= []).push(hint);
    }
  }

  // Action verbs -> intent.
  const actions = ['reset', 'provision', 'install', 'uninstall', 'upgrade', 'access',
                   'license', 'approval', 'purchase', 'order', 'request', 'create',
                   'delete', 'disable', 'enable', 'migrate', 'backup', 'restore'];
  for (const act of actions) {
    if (t.includes(act)) {
      keywords.push(act);
      params.action = params.action ?? act;
    }
  }

  // Urgency / impact hints.
  if (/\b(urgent|critical|asap|immediately|blocked|down|outage)\b/i.test(t)) params.urgency = 1;
  else if (/\b(high|important|soon)\b/i.test(t)) params.urgency = 2;
  else params.urgency = 3;

  if (/\b(all users|company-wide|organization-wide|enterprise|everyone)\b/i.test(t)) params.impact = 1;
  else if (/\b(department|team|several users|multiple)\b/i.test(t)) params.impact = 2;
  else params.impact = 3;

  return { params, keywords };
}

/**
 * Score how well a catalog item matches the extracted parameters.
 */
function scoreMatch(
  item: { name: string; description: string; form_schema: Record<string, unknown>; fulfillment_group_id: string | null },
  params: RouterParams,
  keywords: string[],
): { confidence: number; matchedKeywords: string[] } {
  const haystack = `${item.name} ${item.description}`.toLowerCase();
  const matched: string[] = [];
  let score = 0;

  for (const kw of keywords) {
    if (haystack.includes(kw)) {
      matched.push(kw);
      score += 1;
    }
  }
  // Bonus if form schema has properties we can fill.
  const props = (item.form_schema as Record<string, unknown>).properties ?? {};
  if (Object.keys(props).length > 0) score += 0.5;

  const confidence = Math.min(1, score / Math.max(keywords.length, 1));
  return { confidence, matchedKeywords: matched };
}

/**
 * Service for natural-language service request routing.
 */
export class ServiceRequestRouterService {
  constructor(private readonly db: Db) {}

  /**
   * Route a free-text request: match catalog item, validate params, create the
   * request ticket + approval chain, emit outbox event.
   */
  async routeRequest(
    tenantId: string,
    requesterId: string,
    input: { text: string; title?: string; description?: string; channel?: string },
  ): Promise<RouterResult> {
    return this.db.withTenant(tenantId, async (tx) => {
      const { params, keywords } = extractParams(input.text);

      // 1. Find active catalog items and score them.
      const items = await tx.query<{
        id: string; name: string; description: string; category_id: string | null;
        form_schema: Record<string, unknown>; ui_schema: Record<string, unknown>;
        approval_chain: any[]; fulfillment_group_id: string | null; schema_version: number;
      }>(`
        SELECT id, name, description, category_id, form_schema, ui_schema,
               approval_chain, fulfillment_group_id, schema_version
        FROM catalog_item
        WHERE tenant_id = current_setting('app.tenant_id')::uuid
          AND active = true
      `);

      if (items.length === 0) {
        throw new Error('No active service catalog items found for this tenant');
      }

      const scored = items.map((row) => {
        const { confidence, matchedKeywords } = scoreMatch(row, params, keywords);
        return { row, confidence, matchedKeywords };
      });

      scored.sort((a, b) => b.confidence - a.confidence);
      const best = scored[0];
      if (best.confidence <= 0) {
        throw new Error('No matching service catalog item for this request');
      }

      const match: RouterMatch = {
        catalogItemId: best.row.id,
        catalogItemName: best.row.name,
        categoryId: best.row.category_id,
        formSchema: best.row.form_schema,
        uiSchema: best.row.ui_schema,
        approvalChain: best.row.approval_chain ?? [],
        fulfillmentGroupId: best.row.fulfillment_group_id,
        confidence: best.confidence,
        matchedKeywords: best.matchedKeywords,
      };

      // 2. Resolve CI references -> ciIds (validate against CMDB).
      const ciIds: string[] = [];
      if (params.ciNames && params.ciNames.length > 0) {
        const ciRes = await tx.query<{ id: string }>(
          `SELECT id FROM config_item
            WHERE tenant_id = current_setting('app.tenant_id')::uuid
              AND lower(name) = ANY($1::text[])`,
          [params.ciNames.map((n) => n.toLowerCase())],
        );
        ciIds.push(...ciRes.map((r) => r.id));
      }

      // 3. Build form_data from extracted params, validate against form_schema.
      const formData: Record<string, unknown> = {
        request_text: input.text,
        extracted_action: params.action,
        extracted_keywords: keywords,
        ci_ids: ciIds,
        ci_names: params.ciNames ?? [],
      };
      // Map any explicitly matched CI into a ci_id form field if the schema expects it.
      const props = (match.formSchema.properties ?? {}) as Record<string, unknown>;
      if (ciIds.length > 0 && ('ci_id' in props || 'ci_ids' in props)) {
        formData.ci_id = ciIds[0];
        formData.ci_ids = ciIds;
      }

      const validate = ajv.compile(match.formSchema);
      const valid = validate(formData);
      if (!valid) {
        throw new Error(`Extracted parameters fail catalog form schema: ${JSON.stringify(validate.errors)}`);
      }

      // 4. Create the request ticket.
      const title = input.title ?? `Service request: ${match.catalogItemName}`;
      const description = input.description ?? input.text;
      const [ticket] = await tx.query<{ id: string; number: string }>(
        `INSERT INTO ticket (tenant_id, type, status, title, description, impact, urgency,
                             requester_id, category_id, assignment_group_id, channel)
         VALUES (current_setting('app.tenant_id')::uuid, 'request', 'new', $1, $2, $3, $4,
                 $5, $6, $7, $8)
         RETURNING id, number`,
        [
          title,
          description,
          params.impact ?? 3,
          params.urgency ?? 3,
          requesterId,
          match.categoryId ?? null,
          match.fulfillmentGroupId ?? null,
          input.channel ?? 'portal',
        ],
      );

      // 5. Write request_detail with validated form_data.
      await tx.query(
        `INSERT INTO request_detail (tenant_id, ticket_id, catalog_item_id, schema_version, form_data)
         VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4)`,
        [ticket.id, match.catalogItemId, best.row.schema_version, JSON.stringify(formData)],
      );

      // 6. Seed pending approval rows per approval_chain.
      for (const stage of match.approvalChain) {
        await tx.query(
          `INSERT INTO approval (tenant_id, ticket_id, stage, approver_role, decision)
           VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, 'pending')`,
          [ticket.id, stage.stage, stage.role],
        );
      }

      // 7. Emit outbox event so ITOM dispatch / automation rules can pick it up.
      await tx.query(
        `INSERT INTO outbox_event (tenant_id, event_type, entity_type, entity_id, payload)
         VALUES (current_setting('app.tenant_id')::uuid, 'service_request.ready', 'ticket', $1, $2)`,
        [ticket.id, JSON.stringify({
          ticketNumber: ticket.number,
          catalogItemId: match.catalogItemId,
          catalogItemName: match.catalogItemName,
          requesterId,
          formData,
          approvalChain: match.approvalChain,
          automatic: true,
        })],
      );

      return {
        ticketId: ticket.id,
        ticketNumber: ticket.number,
        catalogItemId: match.catalogItemId,
        formData,
        schemaVersion: best.row.schema_version,
        approvals: match.approvalChain.map((s, i) => ({
          id: `${ticket.id}-${i}`,
          stage: s.stage,
          approverRole: s.role,
          decision: 'pending',
        })),
        matched: match,
      };
    });
  }

  /**
   * List catalog items that could serve as request targets (for UI typeahead).
   */
  async listCatalogItems(tenantId: string): Promise<Array<{
    id: string; name: string; description: string; categoryId: string | null;
    fulfillmentGroupId: string | null; active: boolean;
  }>> {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query<{
        id: string; name: string; description: string; category_id: string | null;
        fulfillment_group_id: string | null; active: boolean;
      }>(`
        SELECT id, name, description, category_id, fulfillment_group_id, active
        FROM catalog_item
        WHERE tenant_id = current_setting('app.tenant_id')::uuid
        ORDER BY name
      `);
      return rows.map((r) => ({
        id: r.id, name: r.name, description: r.description,
        categoryId: r.category_id, fulfillmentGroupId: r.fulfillment_group_id, active: r.active,
      }));
    });
  }
}
