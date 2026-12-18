/**
 * Cross-replica live updates. The relay publishes a small signal to Redis; each
 * API process subscribes once and fans it out to its own open SSE connections.
 * Signals carry ids only, never ticket content: the browser re-reads through
 * the API, so RLS still decides what each user may see.
 */
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'node:events';
import { createClient } from 'redis';
import { LoggerService } from '../common/logging/logger.service';

export const LIVE_CHANNEL = 'itsm:live';

export interface LiveSignal {
  tenantId: string;
  kind: 'ticket' | 'notification';
  /** Event type, e.g. ticket.created, sla.breached. */
  type: string;
  ticketId?: string;
  /** Requester of the ticket; end users only receive signals for their own tickets. */
  requesterId?: string;
  /** For kind=notification: who received a notification. */
  userIds?: string[];
}

// node-redis v6 client generics vary with options; only a handful of methods are used here.
type RedisClient = { isOpen: boolean; connect(): Promise<unknown>; quit(): Promise<unknown>; publish(channel: string, message: string): Promise<unknown>; subscribe(channel: string, listener: (message: string) => void): Promise<unknown>; on(event: string, fn: (err: Error) => void): unknown };

@Injectable()
export class LiveUpdatesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new LoggerService(LiveUpdatesService.name);
  private readonly local = new EventEmitter();
  private publisher: RedisClient | null = null;
  private subscriber: RedisClient | null = null;

  constructor(private readonly config: ConfigService) {
    this.local.setMaxListeners(0); // one listener per open SSE connection
  }

  async onModuleInit() {
    const client = createClient({
      socket: {
        host: this.config.get('REDIS_HOST') || 'localhost',
        port: parseInt(this.config.get('REDIS_PORT') || '6379', 10),
      },
      password: this.config.get('REDIS_PASSWORD') || undefined,
    });
    client.on('error', (err) => this.logger.warn('Live updates Redis error', { error: err.message }));
    this.publisher = client as unknown as RedisClient;
    this.subscriber = client.duplicate() as unknown as RedisClient;
    this.subscriber.on('error', (err) => this.logger.warn('Live updates Redis subscriber error', { error: err.message }));
    try {
      await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
      await this.subscriber.subscribe(LIVE_CHANNEL, (message) => {
        try {
          this.local.emit('signal', JSON.parse(message) as LiveSignal);
        } catch {
          // ignore malformed messages
        }
      });
    } catch (e) {
      // Live updates are a convenience: the API keeps working without them.
      this.logger.warn('Live updates unavailable (Redis connection failed)', { error: (e as Error).message });
    }
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.subscriber?.quit(), this.publisher?.quit()]);
  }

  async publish(signal: LiveSignal): Promise<void> {
    if (!this.publisher?.isOpen) throw new Error('Live updates publisher is not connected');
    await this.publisher.publish(LIVE_CHANNEL, JSON.stringify(signal));
  }

  /** Subscribe this process's listener; returns an unsubscribe function. */
  listen(fn: (signal: LiveSignal) => void): () => void {
    this.local.on('signal', fn);
    return () => this.local.off('signal', fn);
  }
}
