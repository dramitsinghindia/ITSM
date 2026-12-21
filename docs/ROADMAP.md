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
- [ ] **Duplicate/related incident detection & major-incident linking** — Cluster incoming tickets by embedding + shared CI + time window to suggest parent/child links proactively.
- [x] **Sentiment, urgency & escalation-risk NLP** — Added `analyzeEscalationRisk` (`backend/src/ai/nlp-utils.ts`) scoring outage, executive escalation, SLA pressure, frustration, and urgency signals.
- [x] **Closed-loop Knowledge Base auto-drafting** — Added `draftKnowledgeArticle` (`backend/src/ai/nlp-utils.ts`) producing PII-redacted KB drafts flagged with `requiresHumanReview: true`.
- [ ] **RAG Agent Assist with citations** — Expand hybrid `pgvector` + FTS + RRF retrieval into cited reply drafts strictly filtered by RLS visibility.
- [ ] **SLA breach prediction** — Predict breach risk early from ticket metadata, queue backlog, and assignee load to trigger proactive re-routing.
- [ ] **AI evaluation harness** — Track triage precision/recall, deflection rate, and prompt-injection resilience on a golden dataset before enabling higher `autoApply` thresholds.

## Phase 3 — Strategic (Quarter+)

- [ ] **Automated incident-to-problem mining** — Cluster recurring monitoring incidents (`channel = 'monitoring'`) and propose Problem records linked to shared CIs.
- [ ] **Natural-language Service Request automation router** — Extract structured runbook parameters from requests, validate against CMDB, and dispatch approved requests to ITOM.
- [ ] **End-to-end mTLS & secrets management** (SPIFFE/SPIRE, Vault/KMS rotation).
- [ ] **Policy-as-code (OPA/Cedar)** for dynamic approval, visibility, and SLA routing rules.
- [ ] **WORM audit archival** — Export hash-chained audit logs to immutable object storage with automated tamper verification.
- [ ] **Chaos, failover & DR drills** — Automated DB/Redis failover tests and Postgres PITR verification.
