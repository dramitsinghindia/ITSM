import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { expressMiddleware } from 'cls-rtracer';

export const CORRELATION_ID_HEADER = 'x-correlation-id';

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  // Build the cls-rtracer middleware once, not per request.
  private readonly tracer = expressMiddleware({
    headerName: CORRELATION_ID_HEADER,
    useHeader: true,
    echoHeader: true,
    requestIdFactory: () => randomUUID(),
  });

  use(req: Request, res: Response, next: NextFunction) {
    // Make the id visible to interceptors and filters that read the request header.
    if (!req.headers[CORRELATION_ID_HEADER]) {
      req.headers[CORRELATION_ID_HEADER] = randomUUID();
    }
    this.tracer(req, res, next);
  }
}
