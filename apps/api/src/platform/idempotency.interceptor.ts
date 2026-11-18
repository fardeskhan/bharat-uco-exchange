import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { from, Observable, of } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { CryptoService } from './crypto.service';
import { IDEMPOTENT_KEY } from './decorators';
import { AppError, Errors } from './errors';
import { PrismaService } from './prisma.service';
import { AppRequest } from './request';

const TTL_MS = 24 * 3600 * 1000; // 24h window (§7.2)

function toJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

/**
 * Idempotency (§13.1): same key + same body returns the stored response; same key + different body → 409.
 * A failed request releases the key so the client can retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService,
              private readonly crypto: CryptoService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const isIdem = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!isIdem) return next.handle();
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header (8–128 characters) is required.');
    }
    const userId = req.auth!.userId;
    const endpoint = `${req.method} ${req.route?.path ?? req.path}`;
    const requestHash = this.crypto.sha256(`${endpoint}|${req.path}|${JSON.stringify(req.body ?? {})}`);

    return from(this.claim(userId, key, endpoint, requestHash)).pipe(
      mergeMap((existing) => {
        if (existing) {
          res.status(existing.status);
          return of(existing.body);
        }
        return next.handle().pipe(
          mergeMap((body) =>
            from(
              this.prisma.idempotencyKey.update({
                where: { userId_key: { userId, key } },
                data: { responseStatus: res.statusCode, responseBody: toJson(body) as object },
              }),
            ).pipe(mergeMap(() => of(body))),
          ),
          catchError((err) =>
            from(this.prisma.idempotencyKey.delete({ where: { userId_key: { userId, key } } }).catch(() => undefined)).pipe(
              mergeMap(() => {
                throw err;
              }),
            ),
          ),
        );
      }),
    );
  }

  private async claim(userId: string, key: string, endpoint: string, requestHash: string):
    Promise<{ status: number; body: unknown } | null> {
    await this.prisma.idempotencyKey.deleteMany({ where: { userId, key, expiresAt: { lt: new Date() } } });
    const found = await this.prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
    if (found) {
      if (found.requestHash !== requestHash) throw Errors.conflict('IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.');
      if (found.responseStatus == null) throw Errors.conflict('IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still in progress.');
      return { status: found.responseStatus, body: found.responseBody };
    }
    try {
      await this.prisma.idempotencyKey.create({
        data: { userId, key, endpoint, requestHash, expiresAt: new Date(Date.now() + TTL_MS) },
      });
    } catch {
      throw Errors.conflict('IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still in progress.');
    }
    return null;
  }
}
