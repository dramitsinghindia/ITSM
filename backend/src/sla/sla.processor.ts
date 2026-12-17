import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable } from '@nestjs/common';
import { SlaService, TimerJob } from './sla.service';

export const SLA_QUEUE = 'sla-timers';

@Processor(SLA_QUEUE, { concurrency: 20 })
@Injectable()
export class SlaProcessor extends WorkerHost {
  constructor(private readonly slaService: SlaService) {
    super();
  }

  async process(job: Job<TimerJob, any, string>): Promise<any> {
    const { tenantId, instanceId, generation } = job.data;
    console.log(`Processing SLA timer for ${instanceId} (gen ${generation})`);
    await this.slaService.handleTimer(job.data);
    return { success: true };
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    console.log(`SLA job ${job.id} completed`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {
    console.error(`SLA job ${job.id} failed:`, err);
  }
}
