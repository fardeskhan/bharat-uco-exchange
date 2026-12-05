import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AppRequest, AuthContext, OrgContext } from './request';

export const PUBLIC_KEY = 'ucoex:public';
export const ALLOW_UNVERIFIED_KEY = 'ucoex:allow-unverified';
export const ORG_PERMISSION_KEY = 'ucoex:org-permission';
export const STAFF_KEY = 'ucoex:staff';
export const RATE_LIMIT_KEY = 'ucoex:rate-limit';
export const IDEMPOTENT_KEY = 'ucoex:idempotent';

/** No authentication required. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Email-unverified accounts may call this (profile completion only, §5.2). */
export const AllowUnverified = () => SetMetadata(ALLOW_UNVERIFIED_KEY, true);
/** Org-scoped: requires X-Org-Id with an active membership holding this permission (§5.1 steps 2–3). */
export const OrgPermission = (permission: string | null) => SetMetadata(ORG_PERMISSION_KEY, { permission });
/** Platform staff only: active platform role + 2FA-verified session; optional permission (§13.1, §16.6). */
export const Staff = (permission?: string) => SetMetadata(STAFF_KEY, { permission: permission ?? null });
/** Per-IP rate limit bucket (e.g. auth endpoints 10/min/IP, §16.7). */
/** Per-IP bucket: 'auth' (sign-in, registration, password reset, MFA) or 'refresh' (session renewal, its own limit; D6). */
export type RateLimitBucket = 'auth' | 'refresh';
export const RateLimit = (bucket: RateLimitBucket) => SetMetadata(RATE_LIMIT_KEY, bucket);
/** Requires an Idempotency-Key header (§13.1 "Idem"). */
export const Idempotent = () => SetMetadata(IDEMPOTENT_KEY, true);

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  return req.auth!;
});

export const Org = createParamDecorator((_: unknown, ctx: ExecutionContext): OrgContext => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  return req.org!;
});

export const Req = createParamDecorator((_: unknown, ctx: ExecutionContext): AppRequest => ctx.switchToHttp().getRequest<AppRequest>());
