# ITSM Enterprise & AI/NLP Roadmap

Prioritized roadmap to evolve the ITSM platform into a resilient, observable, AI-assisted enterprise service management platform alongside the companion **ITOM** platform.

## Phase 1 — Quick Wins (1–2 Weeks)

- [x] **Idempotency & retry-safe `ItomSyncConsumer`** — Send `Idempotency-Key` headers on outbound ITOM requests and throw on transient 5xx/network failures so the outbox relay retries with backoff/DLQ instead of silently dropping events.
- [x] **Distributed trace propagation (`traceparent`)** — Propagate W3C `traceparent` headers from outbox events to ITOM API calls so cross-system workflows appear as a single trace in Tempo.
- [x] **Cross-repo E2E integration test** — Added contract/live test script in companion ITOM repo (`scripts/e2e-cross-repo.mjs`) verifying the full bidirectional ITOM↔ITSM lifecycle.
- [x] **Reproducible Docker dev targets / `devcontainer.json`** — Added `.devcontainer/devcontainer.json` for standardized Node 20 + Postgres/Redis development.
- [x] **SLOs & error-budget alerts** — Added `monitoring/prometheus-alerts.yml` (wired in `monitoring/prometheus.yml`) for API 5xx burn rate, p95 latency, outbox lag, and overdue SLA sweeps.

## Phase 2 — Medium Term (1–2 Months)

- [x] **Ticket summarization & shift-handoff notes** — Added role-safe `summarizeThread` (`backend/src/ai/nlp-utils.ts`) separating public replies from internal work notes with PII redaction.
- [x] **Duplicate/related incident detection & major-incident linking** — Added `detectRelatedIncidents` (`backend/src/ai/phase2-ai.ts`) combining cosine/Jaccard similarity, shared CIs, and time window decay.
- [x] **Sentiment, urgency & escalation-risk NLP** — Added `analyzeEscalationRisk` (`backend/src/ai/nlp-utils.ts`) scoring outage, executive escalation, SLA pressure, frustration, and urgency signals.
- [x] **Closed-loop Knowledge Base auto-drafting** — Added `draftKnowledgeArticle` (`backend/src/ai/nlp-utils.ts`) producing PII-redacted KB drafts flagged with `requiresHumanReview: true`.
- [x] **RAG Agent Assist with citations** — Added `buildCitedReplyDraft` (`backend/src/ai/phase2-ai.ts`) producing PII-redacted, `[KB:<id>]`-cited reply drafts requiring agent approval.
- [x] **SLA breach prediction** — Added `predictSlaBreachRisk` (`backend/src/ai/phase2-ai.ts`) scoring breach risk from priority, elapsed ratio, backlog, load, and escalation score.
- [x] **AI evaluation harness** — Added `evaluateAiHarness` and `detectPromptInjection` (`backend/src/ai/phase2-ai.ts`) with tests in `backend/src/ai/phase2-ai.test.ts`.

## Phase 3 — Strategic (Quarter+)

- [x] **Automated incident-to-problem mining** — Cluster recurring monitoring incidents (`channel = 'monitoring'`) and propose Problem records linked to shared CIs. Implemented in `problem-mining.service.ts` with idempotent proposals via `POST /ai/mine-problems`.
- [x] **Natural-language Service Request automation router** — Extract structured runbook parameters from requests, validate against CMDB, and dispatch approved requests to ITOM. Implemented in `service-request-router.service.ts` with catalog matching, parameter validation, and `POST /ai/service-request/route`.
- [x] **End-to-end mTLS & secrets management** (SPIFFE/SPIRE, Vault/KMS rotation). Added tenant-scoped secrets API with memory/Vault/KMS backends, allowlisted rotation generators, rotation checks, and SPIFFE workload identity endpoint; the `env` backend is blocked via the API.
- [x] **Policy-as-code (OPA/Cedar)** for dynamic approval, visibility, and SLA routing rules. Added Rego/Cedar/JSON policy evaluation, authorization, and automation-rule evaluation endpoints with migration `0006` for rule language.
- [x] **WORM audit archival** — Export hash-chained audit logs to immutable object storage with automated tamper verification. Added filesystem/S3 WORM storage, incremental batch archival, manifest verification, and chain-head accessor migration `0005`.
- [x] **Chaos, failover & DR drills** — Automated DB/Redis failover tests and Postgres PITR verification. Added built-in staging drills, tenant-scoped execution tracking, cancel/inspect endpoints, and safety gates for production environments.
