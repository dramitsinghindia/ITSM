import { Injectable, LoggerService as NestLoggerService, Scope } from '@nestjs/common';
import pino, { Logger, Level } from 'pino';
import { id as getCorrelationId } from 'cls-rtracer';

@Injectable({ scope: Scope.TRANSIENT })
export class LoggerService implements NestLoggerService {
  private readonly logger: Logger;
  private readonly context?: string;

  constructor(context?: string) {
    this.context = context;
    this.logger = pino({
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

  setContext(context: string) {
    return new LoggerService(context);
  }

  private getCorrelationId(): string | undefined {
    return getCorrelationId() as string | undefined;
  }

  private addMeta(meta?: Record<string, unknown>): Record<string, unknown> {
    const corrId = this.getCorrelationId();
    return {
      context: this.context,
      correlationId: corrId,
      ...meta,
    };
  }

  log(message: string, meta?: Record<string, unknown>) {
    this.logger.info(this.addMeta(meta), message);
  }

  error(message: string, trace?: string, meta?: Record<string, unknown>) {
    this.logger.error({ ...this.addMeta(meta), err: trace }, message);
  }

  warn(message: string, meta?: Record<string, unknown>) {
    this.logger.warn(this.addMeta(meta), message);
  }

  debug(message: string, meta?: Record<string, unknown>) {
    this.logger.debug(this.addMeta(meta), message);
  }

  verbose(message: string, meta?: Record<string, unknown>) {
    this.logger.trace(this.addMeta(meta), message);
  }

  child(bindings: Record<string, unknown>): LoggerService {
    const child = new LoggerService(this.context);
    child.logger.child(bindings);
    return child;
  }

  getPinoLogger(): Logger {
    return this.logger;
  }
}

export const createLogger = (context: string) => new LoggerService(context);