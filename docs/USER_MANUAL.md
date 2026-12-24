# ITSM Platform — User Manual

This guide covers starting, operating, testing, and integrating the **ITSM (IT Service Management)** platform (NestJS backend, Next.js 14 frontend, PostgreSQL 16 with Row-Level Security, Redis/BullMQ, and observability stack).

## 1. Architecture Overview

- **Backend**: NestJS API (`:4000/api`, Swagger at `:4000/docs`)
- **Frontend**: Next.js 14 agent workspace & portal (`:3000`)
- **Database**: PostgreSQL 16 (`pgvector`, `pgcrypto`, `btree_gist`, `pg_trgm`) with least-privilege `itsm_app` role and enforced tenant RLS
- **Queue / Cache**: Redis 7 + BullMQ (outbox relay, SLA timers, notifications)
- **Observability**: Prometheus (`:9090`), Grafana (`:3001`), Tempo (`:3200`), Loki/Promtail

## 2. Quick Start (Docker Compose)

```bash
cp .env.example .env
# Update JWT_SECRET and other credentials in .env

docker compose up -d
docker compose ps
```

| Service | Default URL | Notes |
| :--- | :--- | :--- |
| Frontend | `http://localhost:3000` | Agent Kanban/table workspace & login |
| Backend API | `http://localhost:4000/api` | Also proxied via frontend `/api` |
| Swagger Docs | `http://localhost:4000/docs` | Interactive OpenAPI UI (`ENABLE_SWAGGER=true`) |
| Health Probes | `http://localhost:4000/api/health` | Also `/live`, `/ready`, `/startup` |
| Metrics | `http://localhost:4000/api/metrics` | Prometheus scrape endpoint |
| Grafana | `http://localhost:3001` | Default `admin` / `admin` |
| Prometheus | `http://localhost:9090` | Scrapes ITSM and ITOM targets |
| Alertmanager | `http://localhost:9094` | Active alerts, silences; sends alert emails |

Stop the stack:

```bash
docker compose down
```

### Demo Credentials (Development Only)

After running migrations with `--seed`, all demo accounts use password `Password123!` in tenant **Acme Corporation** (`00000000-0000-0000-0000-000000000001`):

| Email | Role |
| :--- | :--- |
| `admin@acme.com` | `tenant_admin` |
| `agent1@acme.com` | `tier1_agent` |
| `agent2@acme.com` | `tier2_specialist` |
| `manager@acme.com` | `change_manager` |
| `user1@acme.com` / `user2@acme.com` | `end_user` |

Sample tickets seeded: `INC-000001`–`INC-000004`, `REQ-000001`.

## 3. Database Migrations & Seed

Migrations live in `backend/db/migrations/NNNN_name.sql` and are applied by `backend/src/db/migrate.ts` using the `itsm_owner` role. The API runs as `itsm_app` with no `BYPASSRLS`.

```bash
npm run db:migrate            # apply pending migrations
npm run db:migrate:status     # list applied / pending
npm run db:seed               # load demo data (idempotent)
```

## 4. Day-to-Day API Workflows

### 4.1 Authenticate

```bash
curl -X POST http://localhost:4000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@acme.com","password":"Password123!"}'
```

Export the returned `accessToken`:

```bash
export TOKEN="<accessToken>"
```

Auth endpoints:
- `POST /api/auth/login`
- `POST /api/auth/login/oidc`
- `POST /api/auth/refresh`
- `POST /api/auth/logout` / `POST /api/auth/logout/all`
- `GET /api/auth/me`

### 4.2 Tickets & Transitions

```bash
# List open tickets in agent queues
curl -H "Authorization: Bearer $TOKEN" "http://localhost:4000/api/tickets?queue=my-groups&open=true"

# Create an incident
curl -X POST http://localhost:4000/api/tickets \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"incident","title":"Orders DB unreachable","impact":1,"urgency":1,"category":"monitoring","channel":"monitoring"}'

# Transition status (optimistic concurrency uses version)
curl -X POST http://localhost:4000/api/tickets/<ticket_id>/transition \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"to":"in_progress","version":1,"note":"Investigating"}'
```

### 4.3 SLA, AI Triage & Deflection

- `GET /api/sla/instances/:ticketId` — active SLA clocks
- `POST /api/sla/instances/:id/pause` / `resume` — pause/resume on waiting states
- `GET /api/sla/policies` — configured SLA policies
- `POST /api/ai/triage` — KNN + LLM triage suggestions
- `GET /api/ai/deflect?q=...&sessionId=<uuid>` — hybrid pgvector + FTS knowledge deflection (requires `OPENAI_API_KEY`)
- `GET /api/ai/cluster/:ticketId` — major incident clustering

### 4.4 Notifications & Admin

- `GET /api/notifications?limit=50&unread=true`
- `POST /api/notifications/:id/read`
- `GET|POST|PUT|DELETE /api/admin/tenants` (`tenant_admin` only; provisioning requires `PG_PROVISIONING_USER`)
- `GET /api/admin/users?q=&role=&active=` (`admin:users`; read-only user directory with roles and groups)
- `GET /api/admin/audit?limit=&offset=&action=&entityType=&actorId=&q=` (`admin:audit`; hash-chained audit search)
- `GET /api/admin/outbox/stats`, `GET /api/admin/outbox/dead`, `POST /api/admin/outbox/:id/retry` (`tenant_admin` only)

### 4.5 Admin & Operations Console

Administrators can open the console at `http://localhost:3000/admin` after signing in. The workspace and dashboard headers link to it for `tenant_admin` accounts; `change_manager` accounts see an Audit link that opens `/admin/audit`.

- **Overview** (`/admin`) — platform health, audit chain status, outbox counts, DR drill results, user/SLA/catalog counts, recent audit activity, and SPIFFE identity status.
- **Tenant** (`/admin/tenants`) — edit the current tenant profile/settings and provision new tenants when platform provisioning is enabled.
- **Users & Roles** (`/admin/users`) — searchable read-only directory with role/status filters and a role permission reference.
- **Audit & Compliance** (`/admin/audit`) — searchable audit log, chain verification, incremental WORM archival, and archive manifest verification.
- **Operations** (`/admin/operations`) — outbox dead-letter retry, tenant-scoped secrets (list/reveal/set/rotate/delete/rotation check), policy evaluation/authorization, and DR drill execution/cancellation.
- **Settings & Catalog** (`/admin/settings`) — read-only view of tenant profile, active SLA policies, service catalog items, and workload identity.

Access is enforced by both the UI guard and backend permissions: `tenant_admin` has full console access, `change_manager` can open only Audit & Compliance, and end users cannot access `/admin`.

## 5. ITOM Integration (`ItomSyncConsumer`)

The outbox consumer (`backend/src/events/itom-sync.consumer.ts`) synchronizes ITSM lifecycle events with the companion **ITOM** platform:

- **Change → Maintenance Window & Freeze**:
  - When a `change` transitions to `in_progress`, ITOM receives `POST /v1/maintenance` (and `POST /v1/change-freezes` with `frozen: true` when `risk_level === 'high'`).
  - When the change transitions to `resolved`, `closed`, or `cancelled`, the window is deleted (`DELETE /v1/maintenance/chg-<id>`) and the freeze is lifted (`frozen: false`).
- **Service Request → Automated Runbook**:
  - When a `request` in category `automation` or `itom` transitions to `in_progress`, ITOM receives `POST /v1/runs`.

**When ITOM is offline** (no answer, or HTTP 502/503/504), events wait and are re-checked about once a minute; they do not use up retry attempts and other notifications are unaffected. On recovery each event is checked against the ticket's current status, so a change that finished during the outage does not open a late maintenance window. After 7 days an event falls back to normal retries and is then parked. If ITOM answers with another error (HTTP 500 or 429), normal retries apply: 10 attempts, then parked. `GET /api/admin/outbox/stats` reports `waiting`, and the `ITSMOutboxWaitingForITOM` alert fires after 15 minutes. If you do not use ITOM, set both URLs below to empty.

Configure with:

| Variable | Description |
| :--- | :--- |
| `ITOM_PIPELINE_URL` | Base URL for the ITOM Go alert pipeline (e.g., `http://itom-pipeline:8080`) |
| `ITOM_ORCHESTRATOR_URL` | Base URL for the ITOM TS orchestrator (e.g., `http://itom-orchestrator:8081`) |
| `ITOM_TENANT_ID` | Target ITOM tenant header (`X-Tenant-ID`, default `default`) |
| `ITOM_API_KEY` | Optional API key sent as `X-API-Key` |

### Ticket escalation

Set up under **Admin > Escalation**: pick a template (small team, mid-size IT, regulated organisation), then adjust it. Also set each group's *next group* and people's managers there.

- **Steps** start when an SLA clock reaches a percentage, or when nobody acknowledges the previous alert in time. Each step alerts people by their relationship to the ticket (its group, the next group, the assignee's manager, a role), and can also move the ticket.
- **I have this** on the ticket acknowledges an escalation and stops the countdown. Moving the ticket to In progress does the same. If a later SLA milestone is reached, alerts resume.
- **Escalate** on the ticket asks for expert help or management attention, with a reason. If nobody acknowledges within 30 minutes, the policy's fallback is alerted.
- A ticket with no group goes to the lowest-tier group. A step that reaches nobody goes to the fallback roles.
- Countdowns pause while a ticket waits for the customer or a supplier. Resolving, closing or cancelling ends the escalation.
- Running escalations keep the rules they started with. Restricted tickets are never moved automatically, and their text never appears in messages.
- Every step is kept in the ticket's escalation history and the audit log. Metrics: `itsm_escalations_total`, `itsm_escalation_acknowledge_seconds`. Set `ESCALATION_ENABLED=false` to switch the engine off.

### Alert emails

Prometheus evaluates `monitoring/prometheus-alerts.yml`; Alertmanager emails the results. Set the `ALERT_*` values in `.env` (see `.env.example`), then:

```bash
docker compose up -d alertmanager
docker compose logs alertmanager          # shows "Alert emails: on"
# send a test alert; the email arrives after about 30 seconds
docker compose exec alertmanager amtool alert add TestAlert severity=warning --annotation='summary="Test alert"' --alertmanager.url=http://localhost:9093
```

You get one email when an alert starts and one when it clears. Unresolved critical alerts repeat every hour, others every 6 hours. While the backend is down, only that alert is sent.

## 6. Running Tests & Builds

### With Local Node.js 20+

```bash
cd backend
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

For integration tests against a migrated PostgreSQL instance:

```bash
npm run test:int
```

### With Docker (no local Node.js required)

```bash
docker run --rm -v "${PWD}/backend:/src:ro" -w /work node:20-alpine sh -c \
  "cp -r /src/package.json /src/package-lock.json /src/tsconfig.json /src/tsconfig.eslint.json /src/.eslintrc.js /src/nest-cli.json /src/src /work/ && npm ci --no-audit --no-fund && npm run lint && npm run typecheck && npm test && npm run build"
```

## 7. Troubleshooting

- **Backend refuses to start with default `JWT_SECRET`**: Set a strong `JWT_SECRET` in `.env` (or `ALLOW_DEV_SECRET=true` strictly for local Compose).
- **Optimistic lock conflict (409) on transition**: Fetch the latest ticket `version` from `GET /api/tickets/:id` and retry.
- **RLS tenant isolation errors**: Ensure every table with `tenant_id` enables and forces RLS before running `migrate.ts` (`app.assert_tenant_rls()`).
- **ITOM sync skipped silently**: Confirm `ITOM_PIPELINE_URL` and/or `ITOM_ORCHESTRATOR_URL` are set in the backend environment.
