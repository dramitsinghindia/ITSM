import { Injectable, OnModuleInit } from '@nestjs/common';
import { Registry, Counter, Histogram, Gauge, collectDefaultMetrics } from 'prom-client';
import { LoggerService } from '../logging/logger.service';

@Injectable()
export class MetricsService implements OnModuleInit {
  private readonly registry: Registry;
  private readonly logger: LoggerService;

  // HTTP metrics
  public readonly httpRequestsTotal: Counter;
  public readonly httpRequestDuration: Histogram;
  public readonly httpRequestSize: Histogram;
  public readonly httpResponseSize: Histogram;

  // Business metrics
  public readonly ticketsCreated: Counter;
  public readonly ticketsTransitioned: Counter;
  public readonly slaBreached: Counter;
  public readonly slaWarnings: Counter;
  public readonly slaOverdue: Gauge;
  public readonly escalations: Counter;
  public readonly escalationAck: Histogram;
  public readonly triageSuggestions: Counter;
  public readonly triageApplied: Counter;
  public readonly deflectionEvents: Counter;
  public readonly deflectionSolved: Counter;

  // System metrics
  public readonly activeUsers: Gauge;
  public readonly queueSize: Gauge;
  public readonly dbConnections: Gauge;
  public readonly redisConnections: Gauge;

  // Outbox relay
  public readonly outboxPublished: Counter;
  public readonly outboxFailures: Counter;
  public readonly outboxDead: Counter;
  public readonly outboxLag: Histogram;
  public readonly outboxBacklog: Gauge;
  public readonly outboxOldestPending: Gauge;

  constructor() {
    this.logger = new LoggerService(MetricsService.name);
    this.registry = new Registry();
    
    // Default metrics (CPU, memory, etc.)
    collectDefaultMetrics({ register: this.registry, prefix: 'itsm_' });

    // HTTP metrics
    this.httpRequestsTotal = new Counter({
      name: 'itsm_http_requests_total',
      help: 'Total HTTP requests',
      labelNames: ['method', 'route', 'status_code', 'tenant'],
      registers: [this.registry],
    });

    this.httpRequestDuration = new Histogram({
      name: 'itsm_http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route', 'tenant'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.httpRequestSize = new Histogram({
      name: 'itsm_http_request_size_bytes',
      help: 'HTTP request size in bytes',
      labelNames: ['method', 'route'],
      buckets: [100, 1000, 10000, 100000, 1000000],
      registers: [this.registry],
    });

    this.httpResponseSize = new Histogram({
      name: 'itsm_http_response_size_bytes',
      help: 'HTTP response size in bytes',
      labelNames: ['method', 'route'],
      buckets: [100, 1000, 10000, 100000, 1000000],
      registers: [this.registry],
    });

    // Business metrics
    this.ticketsCreated = new Counter({
      name: 'itsm_tickets_created_total',
      help: 'Total tickets created',
      labelNames: ['type', 'priority', 'tenant'],
      registers: [this.registry],
    });

    this.ticketsTransitioned = new Counter({
      name: 'itsm_tickets_transitioned_total',
      help: 'Total ticket status transitions',
      labelNames: ['from_status', 'to_status', 'tenant'],
      registers: [this.registry],
    });

    this.slaBreached = new Counter({
      name: 'itsm_sla_breached_total',
      help: 'Total SLA breaches',
      labelNames: ['metric', 'priority', 'tenant'],
      registers: [this.registry],
    });

    this.slaWarnings = new Counter({
      name: 'itsm_sla_warnings_total',
      help: 'Total SLA warnings (75%, 90%)',
      labelNames: ['threshold', 'metric', 'tenant'],
      registers: [this.registry],
    });

    this.slaOverdue = new Gauge({
      name: 'itsm_sla_overdue_instances',
      help: 'Running SLA clocks past their deadline by over 5 minutes with no breach recorded',
      registers: [this.registry],
    });

    this.escalations = new Counter({
      name: 'itsm_escalations_total',
      help: 'Escalation steps fired: step (automatic), manual, or reminder',
      labelNames: ['kind'],
      registers: [this.registry],
    });

    this.escalationAck = new Histogram({
      name: 'itsm_escalation_acknowledge_seconds',
      help: 'Time from an escalation alert to its acknowledgement',
      buckets: [60, 300, 900, 1800, 3600, 14400, 86400],
      registers: [this.registry],
    });

    this.triageSuggestions = new Counter({
      name: 'itsm_triage_suggestions_total',
      help: 'Total AI triage suggestions generated',
      labelNames: ['source', 'tenant'],
      registers: [this.registry],
    });

    this.triageApplied = new Counter({
      name: 'itsm_triage_applied_total',
      help: 'Total AI triage suggestions applied',
      labelNames: ['source', 'tenant'],
      registers: [this.registry],
    });

    this.deflectionEvents = new Counter({
      name: 'itsm_deflection_events_total',
      help: 'Total deflection events shown',
      labelNames: ['outcome', 'tenant'],
      registers: [this.registry],
    });

    this.deflectionSolved = new Counter({
      name: 'itsm_deflection_solved_total',
      help: 'Total deflections that solved the issue',
      labelNames: ['tenant'],
      registers: [this.registry],
    });

    // System metrics
    this.activeUsers = new Gauge({
      name: 'itsm_active_users',
      help: 'Number of active users',
      labelNames: ['tenant'],
      registers: [this.registry],
    });

    this.queueSize = new Gauge({
      name: 'itsm_queue_size',
      help: 'Current queue size',
      labelNames: ['queue', 'tenant'],
      registers: [this.registry],
    });

    this.dbConnections = new Gauge({
      name: 'itsm_db_connections',
      help: 'Database connection pool usage',
      labelNames: ['state'],
      registers: [this.registry],
    });

    this.redisConnections = new Gauge({
      name: 'itsm_redis_connections',
      help: 'Redis connection count',
      registers: [this.registry],
    });

    this.outboxPublished = new Counter({
      name: 'itsm_outbox_published_total',
      help: 'Outbox events delivered to all consumers',
      labelNames: ['event_type'],
      registers: [this.registry],
    });
    this.outboxFailures = new Counter({
      name: 'itsm_outbox_consumer_failures_total',
      help: 'Outbox consumer failures (each is retried)',
      labelNames: ['consumer', 'event_type'],
      registers: [this.registry],
    });
    this.outboxDead = new Counter({
      name: 'itsm_outbox_dead_total',
      help: 'Outbox events parked after exhausting retries',
      labelNames: ['event_type'],
      registers: [this.registry],
    });
    this.outboxLag = new Histogram({
      name: 'itsm_outbox_publish_lag_seconds',
      help: 'Time from event creation to publication',
      buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300, 1800],
      registers: [this.registry],
    });
    this.outboxBacklog = new Gauge({
      name: 'itsm_outbox_backlog',
      help: 'Unpublished outbox events: pending, dead, and waiting (the part of pending held for an offline system)',
      labelNames: ['state'],
      registers: [this.registry],
    });
    this.outboxOldestPending = new Gauge({
      name: 'itsm_outbox_oldest_pending_seconds',
      help: 'Age of the oldest pending outbox event',
      registers: [this.registry],
    });
  }

  onModuleInit() {
    this.logger.log('Metrics service initialized');
  }

  getRegistry(): Registry {
    return this.registry;
  }

  getMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  getContentType(): string {
    return this.registry.contentType;
  }

  // Helper methods for business metrics
  recordTicketCreated(type: string, priority: number, tenant: string) {
    this.ticketsCreated.inc({ type, priority: String(priority), tenant });
  }

  recordTicketTransition(from: string, to: string, tenant: string) {
    this.ticketsTransitioned.inc({ from_status: from, to_status: to, tenant });
  }

  recordSlaBreach(metric: 'response' | 'resolution', priority: number, tenant: string) {
    this.slaBreached.inc({ metric, priority: String(priority), tenant });
  }

  recordSlaWarning(threshold: number, metric: 'response' | 'resolution', tenant: string) {
    this.slaWarnings.inc({ threshold: String(threshold), metric, tenant });
  }

  recordTriageSuggestion(source: 'knn' | 'llm', tenant: string) {
    this.triageSuggestions.inc({ source, tenant });
  }

  recordTriageApplied(source: 'knn' | 'llm', tenant: string) {
    this.triageApplied.inc({ source, tenant });
  }

  recordDeflectionEvent(outcome: 'shown' | 'viewed' | 'solved' | 'ticket_created', tenant: string) {
    this.deflectionEvents.inc({ outcome, tenant });
    if (outcome === 'solved') {
      this.deflectionSolved.inc({ tenant });
    }
  }

  setActiveUsers(count: number, tenant: string) {
    this.activeUsers.set({ tenant }, count);
  }

  setQueueSize(queue: string, size: number, tenant: string) {
    this.queueSize.set({ queue, tenant }, size);
  }

  setDbConnections(active: number, idle: number) {
    this.dbConnections.set({ state: 'active' }, active);
    this.dbConnections.set({ state: 'idle' }, idle);
  }

  setRedisConnections(count: number) {
    this.redisConnections.set({}, count);
  }
}