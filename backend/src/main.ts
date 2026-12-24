import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from './common/exception/all-exceptions.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { CorrelationIdMiddleware } from './common/logging/correlation-id.middleware';
import { LoggerService } from './common/logging/logger.service';
import { httpMetrics } from './common/metrics/http-metrics.middleware';
import { MetricsService } from './common/metrics/metrics.service';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

const WEAK_JWT_SECRETS = new Set([
  'dev-secret-change-in-production',
  'dev-secret',
  'secret',
  'changeme',
  'test-secret',
]);

function validateSecurityEnv() {
  const isProd = process.env.NODE_ENV === 'production';
  const allowDev = process.env.ALLOW_DEV_SECRET === 'true';
  const jwtSecret = (process.env.JWT_SECRET ?? '').trim();
  if (isProd && !allowDev && (!jwtSecret || jwtSecret.length < 16 || WEAK_JWT_SECRETS.has(jwtSecret))) {
    throw new Error('Refusing to start in production: JWT_SECRET must be a strong non-default secret (>=16 chars)');
  }
}

async function bootstrap() {
  validateSecurityEnv();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = await app.resolve(LoggerService);
  app.useLogger(logger);
  app.enableShutdownHooks();

  // First in the chain, so every response is counted, whatever produced it.
  app.use(httpMetrics(app.get(MetricsService)));

  // Security
  const swaggerEnabled = process.env.ENABLE_SWAGGER !== 'false';
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: swaggerEnabled ? ["'self'", "'unsafe-inline'"] : ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
  // Refresh tokens travel in an httpOnly cookie.
  app.use(cookieParser());

  // Correlation ID middleware - get instance from DI container
  const correlationIdMiddleware = app.get(CorrelationIdMiddleware);
  app.use(correlationIdMiddleware.use.bind(correlationIdMiddleware));

  // CORS
  const rawOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: rawOrigins.length === 1 ? rawOrigins[0] : rawOrigins,
    credentials: true,
  });

  // Global pipes
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    })
  );

  // Global filters
  app.useGlobalFilters(new AllExceptionsFilter(logger));

  // Global interceptors
  app.useGlobalInterceptors(
    new LoggingInterceptor(logger),
    new ResponseInterceptor(),
  );

  // API prefix
  app.setGlobalPrefix('api');

  // Swagger / OpenAPI docs
  if (process.env.ENABLE_SWAGGER !== 'false') {
    const config = new DocumentBuilder()
      .setTitle('ITSM Platform API')
      .setDescription('Enterprise IT Service Management Platform')
      .setVersion('2.0.0')
      .addBearerAuth(
        { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        'access-token'
      )
      .addTag('auth', 'Authentication & Authorization')
      .addTag('tickets', 'Ticket Management')
      .addTag('sla', 'SLA Management')
      .addTag('ai', 'AI Triage & Deflection')
      .addTag('admin', 'Administration')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  const port = parseInt(process.env.PORT || '4000', 10);
  await app.listen(port);
  logger.log(`ITSM API running on http://localhost:${port}/api`);
  logger.log(`API docs available at http://localhost:${port}/docs`);
}

bootstrap();
