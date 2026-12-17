# ITSM Platform

A production-grade IT Service Management platform built with:
- **Backend**: NestJS + PostgreSQL + Redis + BullMQ
- **Frontend**: Next.js 14 + React 18 + Tailwind CSS + @dnd-kit
- **Database**: PostgreSQL 16 with pgvector, pgcrypto, btree_gist, pg_trgm

## Architecture

```
itsm-platform/
├── db/
│   ├── schema.sql      # Complete PostgreSQL schema with RLS, SLA, KB, CMDB, Audit
│   └── seed.sql        # Demo tenant with sample data
├── backend/
│   ├── src/
│   │   ├── tickets/    # Ticket CRUD, transitions, comments, SSE stream
│   │   ├── sla/        # SLA clock engine (business hours, generation-based timers)
│   │   ├── ai/         # Triage (KNN + LLM) + Deflection (pgvector + FTS + RRF)
│   │   └── health/     # Health check endpoint
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── app/        # Next.js App Router pages
│   │   ├── components/ # UI components (shadcn-style) + workspace components
│   │   ├── lib/        # API client, types, shared ticker
│   │   └── hooks/      # Custom React hooks
│   └── Dockerfile
└── docker-compose.yml
```

## Quick Start

### Prerequisites
- Docker & Docker Compose
- Node.js 20+ (for local development without Docker)

### Using Docker (Recommended)

```bash
# Start all services
docker-compose up

# Or run in background
docker-compose up -d

# View logs
docker-compose logs -f backend
docker-compose logs -f frontend
```

Services will be available at:
- **Frontend**: http://localhost:3000
- **Backend API**: http://localhost:4000
- **Health Check**: http://localhost:4000/health
- **PostgreSQL**: localhost:5432 (user: itsm_owner, password: itsm_password, db: itsm)
- **Redis**: localhost:6379

### Local Development

```bash
# Install dependencies
npm install

# Start PostgreSQL & Redis only
docker-compose up -d postgres redis

# Start backend (Terminal 1)
npm run dev:backend

# Start frontend (Terminal 2)
npm run dev:frontend
```

### Database Reset

```bash
# Reset database (destroys all data)
npm run db:reset

# Re-seed with demo data
npm run db:seed
```

## Features

### Ticket Management
- Multi-type tickets: Incident, Request, Problem, Change
- State machine with valid transitions
- Optimistic concurrency control (version-based)
- Assignment groups & escalation
- Major incident tracking

### SLA Engine
- Business hours calendars with IANA timezones & DST support
- Holidays & split shifts
- Generation-based timer jobs (stale jobs auto-expire)
- Warning thresholds (75%, 90%) + breach detection
- Pause/resume on pending_customer / pending_vendor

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

## API Endpoints

### Tickets
```
GET    /api/tickets?queue=my-groups&open=true
GET    /api/tickets/stream?queue=my-groups     # SSE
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

## Demo Credentials

After seeding, the demo tenant has:
- **Tenant**: Acme Corporation (00000000-0000-0000-0000-000000000001)
- **Admin**: admin@acme.com (tenant_admin)
- **Agents**: agent1@acme.com, agent2@acme.com (agent)
- **Manager**: manager@acme.com (group_manager)
- **End Users**: user1@acme.com, user2@acme.com (end_user)

Sample tickets: INC-000001 through INC-000004, REQ-000001

## Project Structure Details

### Database Schema (db/schema.sql)
- **Tenancy**: tenant, app_user (roles), assignment_group, group_member
- **Tickets**: ticket_counter (gapless numbers), priority_matrix, ticket, ticket_comment, attachment, ticket_link
- **Type Extensions**: incident_detail, request_detail (catalog), problem_detail, change_detail, approval, fulfillment_task
- **CMDB**: ci_class, config_item, ci_relationship, ticket_ci, blast_radius function
- **Knowledge**: kb_article, kb_article_version, kb_chunk (embeddings + tsvector), known_error, deflection_event
- **SLA**: business_calendar, sla_policy, sla_instance
- **Automation**: automation_rule, rule_execution, outbox_event, inbound_delivery, webhook_endpoint
- **Audit**: audit_log (partitioned), audit_chain_head, verify_audit_chain()

### Backend Services
- **TicketsService**: Queue filtering, transitions with optimistic locking, SSE streaming
- **SlaService**: Pure state machine (testable), business-calendar arithmetic, BullMQ timer jobs
- **TriageService**: KNN + LLM, major incident clustering
- **DeflectionService**: Hybrid search with RRF, embedding cache

### Frontend Components
- **TicketBoard**: Kanban with drag-and-drop, SLA-first sorting
- **TicketList**: Sortable table (SLA, priority, number, updated)
- **TicketDrawer**: Activity, comments (internal/external), triage panel, transitions
- **SlaBadge**: Tone-based (ok/warn/critical/breached/paused/met), tooltip with due time
- **useNow**: Shared 1-second ticker via useSyncExternalStore

## Environment Variables

See `.env.example` for all options.

## License

MIT