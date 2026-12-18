import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from './common/exception/all-exceptions.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { CorrelationIdMiddleware } from './common/logging/correlation-id.middleware';
import { LoggerService } from './common/logging/logger.service';
import { HttpMetricsInterceptor } from './common/metrics/http-metrics.interceptor';
import { MetricsService } from './common/metrics/metrics.service';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = await app.resolve(LoggerService);
  app.useLogger(logger);
  app.enableShutdownHooks();

  // Security
  app.use(helmet());
  // Refresh tokens travel in an httpOnly cookie.
  app.use(cookieParser());

  // Correlation ID middleware - get instance from DI container
  const correlationIdMiddleware = app.get(CorrelationIdMiddleware);
  app.use(correlationIdMiddleware.use.bind(correlationIdMiddleware));

  // CORS
  app.enableCors({
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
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
    new HttpMetricsInterceptor(app.get(MetricsService)),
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
