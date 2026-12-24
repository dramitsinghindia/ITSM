import { NextFunction, Request, Response } from 'express';
import type { MetricsService } from './metrics.service';

/**
 * Counts and times every response as it is actually sent.
 *
 * This is middleware rather than a Nest interceptor on purpose: interceptors run
 * after guards, so requests that fail while authenticating (for example every
 * signed-in request while the database is down) would never be counted, and they
 * see the thrown error rather than the status the exception filter chose.
 *
 * Long-lived event streams end by the client disconnecting, which does not emit
 * "finish", so they do not distort the latency histogram.
 */
export function httpMetrics(metrics: MetricsService) {
  return (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const labels = {
        method: req.method,
        // The route pattern, never the raw path: unknown URLs must not create new series.
        route: req.route?.path ?? 'unmatched',
        tenant: (req as Request & { user?: { tenantId?: string } }).user?.tenantId ?? 'unknown',
      };
      metrics.httpRequestsTotal.inc({ ...labels, status_code: String(res.statusCode) });
      metrics.httpRequestDuration.observe(labels, Number(process.hrtime.bigint() - start) / 1e9);
    });
    next();
  };
}
