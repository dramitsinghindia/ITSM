# ITSM Platform

Enterprise-grade IT Service Management platform built with:

> **User Manual**: See [docs/USER_MANUAL.md](docs/USER_MANUAL.md) for the full operational guide, demo credentials, API workflows, ITOM integration, and Docker test commands.
>
> **Roadmap**: See [docs/ROADMAP.md](docs/ROADMAP.md) for planned enterprise hardening and AI/NLP features.
- **Backend**: NestJS + PostgreSQL 16 + Redis + BullMQ
- **Frontend**: Next.js 14 + React 18 + Tailwind CSS + Radix UI + @dnd-kit
- **Database**: PostgreSQL 16 with pgvector, pgcrypto, btree_gist, pg_trgm
- **Observability**: Prometheus + Grafana + Loki + Tempo (OpenTelemetry)
- **Auth**: JWT + OIDC (Keycloak/Entra/Auth0 ready), RBAC + ABAC, refresh token rotation

## Architecture

```
itsm-platform/
├── backend/                            # NestJS Application
│   ├── db/
│   │   ├── migrations/                 # Versioned SQL: 0001 core schema, 0002 additions, 0003 app role/RLS
│   │   └── seed.sql                    # Demo tenant with sample data (idempotent)
│   ├── src/
│   │   ├── main.ts                     # Bootstrap with security, CORS, Swagger, interceptors
│   │   ├── app.module.ts               # DI wiring for all modules
│   │   ├── auth/                       # JWT, OIDC, roles guard, permissions guard
│   │   ├── tickets/                    # Ticket CRUD, transitions, comments, SSE stream
│   │   ├── sla/                        # SLA clock engine (business hours, generation-based timers)
│   │   ├── ai/                         # Triage (KNN+LLM) + Deflection (pgvector+FTS+RRF)
│   │   ├── health/                     # Health indicators (DB, Redis, SLA)
│   │   ├── notification/               # Email/Slack/Teams/in-app notifications
│   │   ├── tenant/                     # Multi-tenant management
│   │   ├── common/                     # Logging, metrics, exception filter, interceptors
│   │   └── ...
│   └── Dockerfile
├── frontend/                           # Next.js 14 Application
│   ├── src/
│   │   ├── app/                        # App Router: /auth/login, /workspace, /dashboard
│   │   ├── components/                 # UI primitives (Radix) + workspace components
│   │   ├── lib/                        # API client (auto-refresh), types, auth context
│   │   └── ...
│   └── Dockerfile
├── k8s/                                # Kubernetes manifests (Deployments, HPA, Ingress)
├── monitoring/                         # Prometheus, Grafana, Tempo, Loki configs
├── .github/workflows/                  # CI/CD pipelines
├── docker-compose.yml                  # Full local stack (Postgres, Redis, Backend, Frontend, Prometheus, Grafana, Tempo, Loki)
└── .env.example                        # Environment template
```

## Quick Start

### Prerequisites
- Docker & Docker Compose
- Node.js 20+ (for local development without Docker)

### Using Docker (Recommended)

```bash
# Clone the repo
git clone https://github.com/dramitsinghindia/ITSM.git
cd ITSM

# Copy environment file
cp .env.example .env
# Edit .env with your secrets (JWT_SECRET, SMTP, OIDC, etc.)

# Start all services
docker-compose up -d

# View logs
docker-compose logs -f backend
docker-compose logs -f frontend
```

Services will be available at:
- **Frontend**: http://localhost:3000
- **Backend API**: http://localhost:4000/api (also proxied at http://localhost:3000/api)
- **API Docs (Swagger)**: http://localhost:4000/docs
- **Health Check**: http://localhost:4000/api/health
- **Metrics (Prometheus)**: http://localhost:4000/api/metrics
- **Grafana**: http://localhost:3001 (admin/admin)
- **Prometheus**: http://localhost:9090
- **Tempo (Tracing)**: http://localhost:3200
- **PostgreSQL**: localhost:5432, db `itsm` (owner `itsm_owner` / `itsm_password`; app role `itsm_app` / `itsm_app_password` by default)
- **Redis**: localhost:6379

### Local Development

```bash
# Install dependencies
npm install

# Start PostgreSQL & Redis only
docker-compose up -d postgres redis

# Start backend (Terminal 1)
cd backend && npm run start:dev

# Start frontend (Terminal 2)
cd frontend && npm run dev
```

### Database migrations and roles

Schema changes are versioned SQL files in `backend/db/migrations/NNNN_name.sql`, applied in order by
`backend/src/db/migrate.ts` (recorded with checksums in `schema_migrations`, serialised by an advisory lock).
In Docker Compose a one-shot `migrate` service runs before the backend; in Kubernetes it is an init container.

Two database roles are used:

| Role | Used by | Privileges |
|---|---|---|
| `itsm_owner` | migrations only | owns the schema |
| `itsm_app` | the API and workers | no superuser, no `BYPASSRLS`: row-level security enforces tenant isolation, end-user visibility and work-note hiding |

`itsm_worker` is a narrower role the app switches to (`SET LOCAL ROLE`) for the cross-tenant SLA sweep.
Creating/deleting tenants through the API needs a separate provisioning role (`PG_PROVISIONING_USER`); it is disabled by default.

```bash
npm run db:migrate            # apply pending migrations (docker compose)
npm run db:migrate:status     # list applied / pending
npm run db:seed               # load demo data (idempotent)
docker compose down -v && docker compose up -d   # reset everything (destroys all data)
```

Rules for new migrations: never edit an applied file (the runner refuses on checksum mismatch);
add a new `NNNN_*.sql`. Every table with a `tenant_id` column must enable and force RLS, or the
runner fails the deploy (`app.assert_tenant_rls()`). `npm run test:int` (backend) proves the isolation as `itsm_app`.

## Features

### Authentication & Authorization
- **JWT access tokens** (15 min expiry) + **refresh tokens** (7 day expiry) with rotation
- **OIDC/OAuth2** support (Keycloak, Microsoft Entra ID, Auth0, etc.)
- **RBAC**: tenant_admin, change_manager, tier2_specialist, tier1_agent, end_user roles
- **ABAC**: Fine-grained permissions (tickets:read, tickets:write, sla:write, kb:publish, admin:audit, etc.)
- **Rate limiting**: global limit (default 300/min, `RATE_LIMIT_DEFAULT`) with stricter per-route limits (login: 10/min, AI: 30/min)
- **Refresh token revocation** on logout and token reuse detection

### Security
- **Helmet** security headers
- **Correlation IDs** for distributed tracing
- **Structured JSON logging** with PII redaction (passwords, tokens, authorization headers)
- **Global exception handling** with sanitized error responses
- **Swagger/OpenAPI** documentation with bearer auth

### Ticket Management
- Multi-type tickets: Incident, Request, Problem, Change
- State machine with valid transitions
- **Optimistic concurrency control** (version-based)
- Assignment groups
- Escalation policies: SLA milestones and unanswered alerts, acknowledgement, fallbacks, full history (Admin > Escalation)
- Major incident tracking
- SSE live updates across all connected agents

### SLA Engine
- Business hours calendars with IANA timezones & DST support
- Holidays & split shifts
- Generation-based timer jobs (stale jobs auto-expire)
- Warning thresholds (75%, 90%) + breach detection
- Pause/resume on pending_customer / pending_vendor
- Health check for overdue SLA instances

### AI-Powered Triage
- KNN similarity voting over resolved tickets (pgvector)
- LLM fallback with tenant-scoped label validation
- Confidence-capped suggestions (never auto-applies above 0.8)
- Major incident clustering (similar tickets + shared CIs)

### Knowledge Deflection
- Hybrid retrieval: pgvector + PostgreSQL full-text search
- Reciprocal Rank Fusion (RRF) merging
- RLS-enforced visibility (public/internal/restricted)
- Feedback tracking for deflection rate analytics

### Agent Workspace
- Kanban board (drag-and-drop with @dnd-kit)
- Sortable table view
- Real-time updates via SSE
- SLA countdown badges (shared 1-second ticker)
- Ticket drawer with activity feed, comments, triage suggestions
- Notification center (in-app)

### CMDB
- CI classes with hierarchy
- Configuration items with attributes
- Relationship graph (runs_on, depends_on, etc.)
- Blast radius calculation (recursive CTE)

### Audit & Compliance
- Hash-chained immutable audit log
- Range-partitioned by month
- Tamper verification function
- WORM export ready

### Observability
- **Metrics**: Prometheus endpoint at `/metrics` (HTTP, business, system metrics)
- **Tracing**: OpenTelemetry via Tempo (OTLP gRPC + HTTP)
- **Logging**: Structured JSON logs to Loki
- **Dashboards**: Pre-built Grafana dashboard (API latency, SLA breaches, ticket volume, AI deflection)
- **Health probes**: `/health/live`, `/health/ready`, `/health/startup` for Kubernetes

### Multi-Tenancy
- Row-Level Security (RLS) enforced at the database level
- Per-tenant data isolation with `app.tenant_id` session variable
- Tenant onboarding and management API
- Per-tenant feature flags

## API Endpoints

### Authentication
```
POST   /api/auth/login              # Email/password login
POST   /api/auth/login/oidc         # OIDC token login
POST   /api/auth/refresh            # Rotate access token
POST   /api/auth/logout             # Revoke refresh token
POST   /api/auth/logout/all         # Revoke all user tokens
GET    /api/auth/me                 # Current user profile
```

### Tickets
```
GET    /api/tickets?queue=my-groups&open=true
POST   /api/tickets                 # create: SLA clocks start from matching policies, emits ticket.created
GET    /api/tickets/options         # categories (and groups for staff) for the create form
GET    /api/tickets/stream?queue=my-groups&access_token=...   # SSE (EventSource cannot send headers)
GET    /api/tickets/:id
GET    /api/tickets/:id/activity
POST   /api/tickets/:id/comments
POST   /api/tickets/:id/transition
POST   /api/tickets/:id/triage/accept
```

### SLA
```
GET    /api/sla/instances/:ticketId
POST   /api/sla/instances/:id/pause
POST   /api/sla/instances/:id/resume
GET    /api/sla/policies
```

### AI
```
POST   /api/ai/triage
GET    /api/ai/deflect?q=...&sessionId=<uuid>   # tenant/user come from the token; needs OPENAI_API_KEY
POST   /api/ai/deflect/feedback
GET    /api/ai/cluster/:ticketId
```

### Notifications
```
GET    /api/notifications?limit=50&unread=true
POST   /api/notifications/:id/read
POST   /api/notifications
```

### Admin (tenant_admin only)
```
GET    /api/admin/tenants
POST   /api/admin/tenants
GET    /api/admin/tenants/:id
PUT    /api/admin/tenants/:id
DELETE /api/admin/tenants/:id
```

### System
```
GET    /api/health                  # Basic health
GET    /api/health/live             # Kubernetes liveness
GET    /api/health/ready            # Kubernetes readiness
GET    /api/health/startup          # Kubernetes startup
GET    /api/metrics                 # Prometheus metrics
GET    /docs                        # Swagger UI
```

## Demo Credentials

After seeding a fresh database, the demo tenant has (all demo accounts use the password `Password123!`, for local development only):
- **Tenant**: Acme Corporation (00000000-0000-0000-0000-000000000001)
- **Admin**: admin@acme.com (tenant_admin)
- **Agents**: agent1@acme.com (tier1_agent), agent2@acme.com (tier2_specialist)
- **Manager**: manager@acme.com (change_manager)
- **End Users**: user1@acme.com, user2@acme.com (end_user)

Sample tickets: INC-000001 through INC-000004, REQ-000001

## CI/CD

GitHub Actions pipelines:
- **CI** (`.github/workflows/ci.yml`): backend lint, typecheck, unit tests and build; frontend typecheck and build; schema + seed applied to a real pgvector Postgres; Trivy scan
- **CD** (`.github/workflows/cd.yml`): build & push `ghcr.io/<owner>/itsm-backend` and `itsm-frontend` images; Kubernetes deploy runs only when the repository variable `ENABLE_K8S_DEPLOY=true` and a `KUBECONFIG` secret are set

## Kubernetes

Manifests in `k8s/`:
- `namespace.yaml` — prod & staging namespaces
- `postgres.yaml` — StatefulSet with pgvector
- `redis.yaml` — Deployment
- `backend.yaml` — Deployment with HPA, probes, secrets
- `frontend.yaml` — Deployment
- `ingress.yaml` — TLS ingress with cert-manager
- `hpa.yaml` — HorizontalPodAutoscaler

## Environment Variables

See `.env.example` for all options. Key production variables:

| Variable | Description | Default |
|----------|-------------|---------|
| `JWT_SECRET` | Signing key for access/refresh tokens (rejected in prod if default) | `dev-secret-change-in-production` |
| `ALLOW_DEV_SECRET` | Allow default JWT secret in local dev Compose only | `false` |
| `ITOM_PIPELINE_URL` | ITOM Go alert pipeline base URL for Change->Maintenance sync | (empty) |
| `ITOM_ORCHESTRATOR_URL` | ITOM TS orchestrator URL for blast-radius collision & catalog runs | (empty) |
| `JWT_EXPIRES_IN` | Access token TTL | `15m` |
| `JWT_REFRESH_EXPIRES_IN` | Refresh token TTL | `7d` |
| `OIDC_ISSUER` | OIDC issuer URL (e.g. Azure AD) | (empty) |
| `OIDC_AUDIENCE` | OIDC audience | (empty) |
| `AUTH_AUTO_PROVISION` | Auto-create users on OIDC login | `false` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | Email delivery | (empty) |
| `SLACK_WEBHOOK_URL` | Slack notifications | (empty) |
| `TEAMS_WEBHOOK_URL` | Teams notifications | (empty) |
| `LOG_LEVEL` | Pino log level | `info` |
| `ENABLE_SWAGGER` | Enable Swagger docs | `true` |
| `RATE_LIMIT_DEFAULT` | Default requests per minute | `100` |
| `RATE_LIMIT_AUTH` | Auth endpoint limit | `10` |
| `RATE_LIMIT_AI` | AI endpoint limit | `20` |

## License

MIT