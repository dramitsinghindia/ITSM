import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { expressMiddleware } from 'cls-rtracer';

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    // Use cls-rtracer's expressMiddleware which handles everything
    const middleware = expressMiddleware({
      headerName: 'x-correlation-id',
      echoHeader: true,
    });
    middleware(req, res, next);
  }
}

export const CORRELATION_ID_HEADER = 'x-correlation-id';