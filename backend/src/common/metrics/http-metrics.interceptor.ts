import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { Request, Response } from 'express';
import { MetricsService } from './metrics.service';
import { LoggerService } from '../logging/logger.service';

interface AuthenticatedRequest extends Request {
  user?: {
    tenantId?: string;
    [key: string]: unknown;
  };
}

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  private readonly logger: LoggerService;

  constructor(private readonly metricsService: MetricsService) {
    this.logger = new LoggerService(HttpMetricsInterceptor.name);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    
    const startTime = Date.now();
    const method = request.method;
    const route = this.getRoutePattern(request);
    const tenant = request.user?.tenantId || 'unknown';

    return next.handle().pipe(
      tap({
        next: () => {
          const duration = (Date.now() - startTime) / 1000;
          const statusCode = response.statusCode;
          
          this.metricsService.httpRequestsTotal.inc({
            method,
            route,
            status_code: String(statusCode),
            tenant,
          });
          
          this.metricsService.httpRequestDuration.observe(
            { method, route, tenant },
            duration
          );
        },
        error: (error) => {
          const duration = (Date.now() - startTime) / 1000;
          const statusCode = error.status || 500;
          
          this.metricsService.httpRequestsTotal.inc({
            method,
            route,
            status_code: String(statusCode),
            tenant,
          });
          
          this.metricsService.httpRequestDuration.observe(
            { method, route, tenant },
            duration
          );
        },
      })
    );
  }

  private getRoutePattern(request: Request): string {
    // Use route pattern if available (from router)
    return request.route?.path || request.path;
  }
}