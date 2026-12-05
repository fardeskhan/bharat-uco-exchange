import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';

// Uniform error format (v3.2 §16.7, §13.1): {error:{code, message, request_id, details}}. No stack traces to clients.
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    /** Sent as the Retry-After header (seconds), e.g. on 429. */
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export const Errors = {
  validation: (details?: unknown) => new AppError(400, 'VALIDATION_ERROR', 'The request is invalid.', details),
  unknownField: (fields: string[]) => new AppError(400, 'UNKNOWN_FIELD', 'The request contains fields that are not allowed.', { fields }),
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.'),
  forbidden: (msg = 'You are not allowed to perform this action.') => new AppError(403, 'FORBIDDEN', msg),
  // SPEC-03: anything outside the caller's org scope is "not found", whether or not it exists.
  notFound: () => new AppError(404, 'NOT_FOUND', 'Not found.'),
  conflict: (code: string, msg: string) => new AppError(409, code, msg),
  business: (code: string, msg: string, details?: unknown) => new AppError(422, code, msg, details),
  rateLimited: (retryAfterSeconds?: number) => new AppError(429, 'RATE_LIMITED', 'Too many requests. Try again later.', undefined, retryAfterSeconds),
};

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = req.requestId ?? null;

    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong.';
    let details: unknown;

    if (exception instanceof AppError) {
      ({ status, code, message, details } = exception);
      if (exception.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(exception.retryAfterSeconds));
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION_ERROR' : 'HTTP_ERROR';
      message = status === 404 ? 'Not found.' : exception.message;
    } else {
      this.log.error(`request_id=${requestId} ${(exception as Error)?.stack ?? String(exception)}`);
    }
    res.status(status).json({ error: { code, message, request_id: requestId, ...(details !== undefined ? { details } : {}) } });
  }
}
