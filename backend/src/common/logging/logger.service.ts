import { Injectable, LoggerService as NestLoggerService, Scope } from '@nestjs/common';
import pino, { Logger, Level } from 'pino';
import { id as getCorrelationId } from 'cls-rtracer';

function createRoot(): Logger {
  return pino({
    level: (process.env.LOG_LEVEL as Level) || 'info',
    transport: process.env.NODE_ENV !== 'production' ? {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' }
    } : undefined,
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    base: { service: 'itsm-backend', env: process.env.NODE_ENV || 'development' },
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token', '*.secret'],
      censor: '[REDACTED]',
    },
  });
}

/** One pino instance (and one pretty-print worker) for the whole process. */
let root: Logger | null = null;

@Injectable({ scope: Scope.TRANSIENT })
export class LoggerService implements NestLoggerService {
  private readonly logger: Logger;
  private readonly context?: string;

  constructor(context?: string, logger?: Logger) {
    this.context = typeof context === 'string' ? context : undefined;
    if (!root) root = createRoot();
    this.logger = logger ?? root;
  }

  setContext(context: string) {
    return new LoggerService(context, this.logger);
  }

  private addMeta(meta?: unknown): Record<string, unknown> {
    const corrId = getCorrelationId() as string | undefined;
    // Nest's own logger calls pass the context name as a string here.
    const extra = typeof meta === 'string' ? { context: meta } : (meta as Record<string, unknown>);
    return {
      context: this.context,
      correlationId: corrId,
      ...extra,
    };
  }

  log(message: string, meta?: Record<string, unknown> | string) {
    this.logger.info(this.addMeta(meta), message);
  }

  error(message: string, trace?: unknown, meta?: Record<string, unknown> | string) {
    const err = trace instanceof Error ? trace.stack ?? trace.message : trace;
    this.logger.error({ ...this.addMeta(meta), err }, message);
  }

  warn(message: string, meta?: Record<string, unknown> | string) {
    this.logger.warn(this.addMeta(meta), message);
  }

  debug(message: string, meta?: Record<string, unknown> | string) {
    this.logger.debug(this.addMeta(meta), message);
  }

  verbose(message: string, meta?: Record<string, unknown> | string) {
    this.logger.trace(this.addMeta(meta), message);
  }

  child(bindings: Record<string, unknown>): LoggerService {
    return new LoggerService(this.context, this.logger.child(bindings));
  }

  getPinoLogger(): Logger {
    return this.logger;
  }
}

export const createLogger = (context: string) => new LoggerService(context);
