import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { LoggerService } from '../logging/logger.service';
import { Request, Response } from 'express';

/** PostgreSQL error codes that are the caller's fault, not ours. */
const PG_CLIENT_ERRORS: Record<string, { status: number; message: string }> = {
  '22P02': { status: HttpStatus.BAD_REQUEST, message: 'Invalid identifier or value format' },
  '23502': { status: HttpStatus.BAD_REQUEST, message: 'A required field is missing' },
  '23503': { status: HttpStatus.BAD_REQUEST, message: 'Referenced record does not exist' },
  '23505': { status: HttpStatus.CONFLICT, message: 'Record already exists' },
  '23514': { status: HttpStatus.BAD_REQUEST, message: 'Value violates a constraint' },
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger: LoggerService;

  constructor(logger: LoggerService) {
    this.logger = logger.child({ filter: 'AllExceptionsFilter' });
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const correlationId = request.headers['x-correlation-id'] as string;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';

    const pgCode = (exception as { code?: string })?.code;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse() as any;
      message = typeof res === 'string' ? res : res.message || exception.message;
      error = (typeof res === 'object' && res.error) || exception.name;
    } else if (pgCode && PG_CLIENT_ERRORS[pgCode]) {
      ({ status, message } = PG_CLIENT_ERRORS[pgCode]);
      error = HttpStatus[status];
    }

    const meta = {
      correlationId,
      method: request.method,
      url: request.url,
      statusCode: status,
      tenant: (request as any).user?.tenantId,
    };
    if (status >= 500) {
      this.logger.error(`Unhandled exception: ${(exception as Error)?.message ?? exception}`, exception, meta);
    } else {
      this.logger.warn(`Request rejected: ${Array.isArray(message) ? message.join('; ') : message}`, meta);
    }

    if (response.headersSent) return;
    // Internal details (stack traces, SQL) stay in the logs, never in the response.
    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      correlationId,
      message,
      error,
    });
  }
}
