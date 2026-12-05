import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { AppConfig } from './platform/config';

export async function createApp(config: AppConfig): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    logger: config.APP_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
    rawBody: true, // §8 control 2: gateway webhooks are verified over the raw request body, never a re-serialized one
  });
  app.setGlobalPrefix('api/v1');
  app.disable('x-powered-by');
  // Client address behind the TLS proxy (rate limits, audit): trust exactly the configured number of proxy hops, no more.
  if (config.TRUST_PROXY_HOPS > 0) app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '256kb' });
  app.use((req: Request & { requestId?: string }, res: Response, next: NextFunction) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    // M7 security pass: the API serves JSON, CSV and PDF only — nothing may frame, script or embed it.
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (config.APP_ENV === 'staging') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.enableCors({
    origin: [config.WEB_ORIGIN],
    credentials: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Org-Id', 'Idempotency-Key', 'X-CSRF-Token'],
    exposedHeaders: ['X-Request-Id'],
  });
  return app;
}
