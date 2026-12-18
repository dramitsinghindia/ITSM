import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable } from '@nestjs/common';

@Processor('tickets', { concurrency: 10 })
@Injectable()
export class TicketsProcessor extends WorkerHost {
  async process(job: Job<any, any, string>): Promise<any> {
    switch (job.name) {
      case 'sla-sweep':
        return this.handleSlaSweep(job);
      case 'triage':
        return this.handleTriage(job);
      case 'deflection':
        return this.handleDeflection(job);
      default:
        console.log(`Unknown job: ${job.name}`);
    }
  }

  private async handleSlaSweep(_job: Job) {
    console.log('Running SLA sweep...');
    return { success: true };
  }

  private async handleTriage(job: Job) {
    console.log('Running triage for ticket:', job.data.ticketId);
    return { success: true };
  }

  private async handleDeflection(job: Job) {
    console.log('Running deflection for:', job.data);
    return { success: true };
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    console.log(`Job ${job.id} completed`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {
    console.error(`Job ${job.id} failed:`, err);
  }
}
