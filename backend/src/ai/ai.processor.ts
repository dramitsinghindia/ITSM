import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable } from '@nestjs/common';
import { TriageService } from './triage.service';
import { IncidentClusterService } from './triage.service';

@Processor('ai', { concurrency: 5 })
@Injectable()
export class AiProcessor extends WorkerHost {
  constructor(
    private readonly triageService: TriageService,
    private readonly clusterService: IncidentClusterService
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    switch (job.name) {
      case 'triage':
        return this.handleTriage(job);
      case 'cluster':
        return this.handleCluster(job);
      default:
        console.log(`Unknown AI job: ${job.name}`);
    }
  }

  private async handleTriage(job: Job) {
    const { ticketId, tenantId } = job.data;
    console.log(`Running triage for ticket ${ticketId}`);
    await this.triageService.triage(tenantId, ticketId);
    return { success: true };
  }

  private async handleCluster(job: Job) {
    const { ticketId, tenantId } = job.data;
    console.log(`Checking cluster for ticket ${ticketId}`);
    await this.clusterService.cluster(tenantId, ticketId);
    return { success: true };
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    console.log(`AI job ${job.id} completed`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {
    console.error(`AI job ${job.id} failed:`, err);
  }
}
