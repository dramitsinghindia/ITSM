# ITSM Platform

Enterprise-grade IT Service Management platform built with:
- **Backend**: NestJS + PostgreSQL 16 + Redis + BullMQ
- **Frontend**: Next.js 14 + React 18 + Tailwind CSS + Radix UI + @dnd-kit
- **Database**: PostgreSQL 16 with pgvector, pgcrypto, btree_gist, pg_trgm
- **Observability**: Prometheus + Grafana + Loki + Tempo (OpenTelemetry)
- **Auth**: JWT + OIDC (Keycloak/Entra/Auth0 ready), RBAC + ABAC, refresh token rotation

## Architecture

```
itsm-platform/
├── db/
│   ├── schema.sql                      # Core PostgreSQL 16+ schema (RLS, SLA, KB, CMDB, Audit)
│   ├── schema-enterprise-additions.sql # Refresh tokens, notifications, feature flags, retention
│   └── seed.sql                        # Demo tenant with sample data
├── backend/                            # NestJS Application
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
- **Backend API**: http://localhost:4000
- **API Docs (Swagger)**: http://localhost:4000/docs
- **Health Check**: http://localhost:4000/health
- **Metrics (Prometheus)**: http://localhost:4000/metrics
- **Grafana**: http://localhost:3001 (admin/admin)
- **Prometheus**: http://localhost:9090
- **Tempo (Tracing)**: http://localhost:3200
- **PostgreSQL**: localhost:5432 (user: itsm_owner, password: itsm_password, db: itsm)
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

### Database Reset

```bash
# Reset database (destroys all data)
docker-compose down -v && docker-compose up -d postgres

# Re-seed with demo data
docker exec -i itsm_postgres psql -U itsm_owner -d itsm < db/schema.sql
docker exec -i itsm_postgres psql -U itsm_owner -d itsm < db/schema-enterprise-additions.sql
docker exec -i itsm_postgres psql -U itsm_owner -d itsm < db/seed.sql
```

## Features

### Authentication & Authorization
- **JWT access tokens** (15 min expiry) + **refresh tokens** (7 day expiry) with rotation
- **OIDC/OAuth2** support (Keycloak, Microsoft Entra ID, Auth0, etc.)
- **RBAC**: tenant_admin, group_manager, agent, end_user roles
- **ABAC**: Fine-grained permissions (tickets:read, tickets:write, sla:write, kb:publish, admin:audit, etc.)
- **Rate limiting**: per-endpoint sliding window (auth: 10/min, AI: 20/min, default: 100/min)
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
- Assignment groups & escalation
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
GET    /api/tickets/stream?queue=my-groups   # SSE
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
GET    /api/ai/deflect?q=...&tenantId=...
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
GET    /health                      # Basic health
GET    /health/live                 # Kubernetes liveness
GET    /health/ready                # Kubernetes readiness
GET    /health/startup              # Kubernetes startup
GET    /metrics                     # Prometheus metrics
GET    /docs                        # Swagger UI
```

## Demo Credentials

After seeding, the demo tenant has:
- **Tenant**: Acme Corporation (00000000-0000-0000-0000-000000000001)
- **Admin**: admin@acme.com (tenant_admin)
- **Agents**: agent1@acme.com, agent2@acme.com (agent)
- **Manager**: manager@acme.com (group_manager)
- **End Users**: user1@acme.com, user2@acme.com (end_user)

Sample tickets: INC-000001 through INC-000004, REQ-000001

## CI/CD

GitHub Actions pipelines:
- **CI** (`.github/workflows/ci.yml`): lint, typecheck, backend tests with Testcontainers, security scan (Trivy + Semgrep)
- **CD** (`.github/workflows/cd.yml`): build & push Docker images to GHCR, deploy to staging, integration tests, deploy to production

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
| `JWT_SECRET` | Signing key for access/refresh tokens | `dev-secret-change-in-production` |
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