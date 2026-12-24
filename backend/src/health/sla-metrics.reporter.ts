import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { LoggerService } from '../common/logging/logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { SlaHealthIndicator } from './indicators/sla.health';

const INTERVAL_MS = 15_000;

/** Keeps itsm_sla_overdue_instances current, independently of anyone calling the health endpoint. */
@Injectable()
export class SlaMetricsReporter implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new LoggerService(SlaMetricsReporter.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly sla: SlaHealthIndicator,
    private readonly metrics: MetricsService,
  ) {}

  onApplicationBootstrap() {
    void this.report();
    this.timer = setInterval(() => void this.report(), INTERVAL_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async report() {
    if (this.busy) return; // a slow database must not pile up queries
    this.busy = true;
    try {
      this.metrics.slaOverdue.set((await this.sla.stats()).overdue);
    } catch (e) {
      this.logger.warn('Could not count overdue SLA clocks', { error: (e as Error).message });
    } finally {
      this.busy = false;
    }
  }
}
