import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { APP_CONFIG, AppConfig } from './config';
import { ALLOW_UNVERIFIED_KEY, ORG_PERMISSION_KEY, PUBLIC_KEY, RATE_LIMIT_KEY, RateLimitBucket, STAFF_KEY } from './decorators';
import { AppError, Errors } from './errors';
import { PrismaService } from './prisma.service';
import { RateLimitService } from './rate-limit.service';
import { AppRequest, clientIp } from './request';
import { TokenService } from './token.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function meta<T>(reflector: Reflector, key: string, ctx: ExecutionContext): T | undefined {
  return reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
}

/** 1st guard: per-IP limits on sensitive public endpoints. */
@Injectable()
export class IpRateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly limiter: RateLimitService,
              @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const bucket = meta<RateLimitBucket>(this.reflector, RATE_LIMIT_KEY, ctx);
    if (!bucket) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const limit = bucket === 'refresh' ? this.config.RATE_LIMIT_REFRESH_PER_MIN : this.config.RATE_LIMIT_AUTH_PER_MIN;
    await this.limiter.hit(`ip:${bucket}:${clientIp(req)}`, limit);
    return true;
  }
}

/** 2nd guard: authentication (§5.1 step 1). The account must be active (or email-unverified on allowed routes). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly tokens: TokenService,
              private readonly prisma: PrismaService, private readonly limiter: RateLimitService,
              @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (meta<boolean>(this.reflector, PUBLIC_KEY, ctx)) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw Errors.unauthenticated();
    const claims = await this.tokens.verifyAccess(header.slice(7));
    if (!claims) throw Errors.unauthenticated();

    const session = await this.prisma.userSession.findUnique({ where: { id: claims.sessionId }, include: { user: true } });
    if (!session || session.userId !== claims.userId || session.revokedAt || session.expiresAt < new Date()) {
      throw Errors.unauthenticated();
    }
    const user = session.user;
    if (user.status !== 'active' && user.status !== 'pending_verification') throw Errors.unauthenticated();
    if (user.status === 'pending_verification' && !meta<boolean>(this.reflector, ALLOW_UNVERIFIED_KEY, ctx)) {
      throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address before doing this.');
    }
    // Initial password: only the routes that let the user secure the account (the same narrow set allowed before e-mail
    // verification: sign-out, 2FA enrolment, own profile and sessions) and the password change itself.
    if (user.passwordChangeRequired && !meta<boolean>(this.reflector, ALLOW_UNVERIFIED_KEY, ctx)) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Set a new password before continuing.');
    }
    await this.limiter.hit(`user:${user.id}`, this.config.RATE_LIMIT_USER_PER_MIN);

    req.auth = {
      userId: user.id,
      sessionId: session.id,
      userStatus: user.status,
      emailVerified: Boolean(user.emailVerifiedAt),
      mfaVerified: Boolean(session.mfaVerifiedAt),
    };
    return true;
  }
}

/** 3rd guard: org scope (§5.1 steps 2–3) or platform staff scope (§16.6). */
@Injectable()
export class PolicyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const orgMeta = meta<{ permission: string | null }>(this.reflector, ORG_PERMISSION_KEY, ctx);
    const staffMeta = meta<{ permission: string | null }>(this.reflector, STAFF_KEY, ctx);
    if (!orgMeta && !staffMeta) return true;
    if (!req.auth) throw Errors.unauthenticated();

    if (staffMeta) {
      const grants = await this.prisma.platformStaffRole.findMany({
        where: { userId: req.auth.userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      });
      if (grants.length === 0) throw Errors.forbidden();
      // Admin endpoints need a 2FA-verified session (§13.1, test S-04).
      if (!req.auth.mfaVerified) throw new AppError(403, 'MFA_REQUIRED', 'Staff actions require a 2FA-verified session.');
      const roles = await this.prisma.role.findMany({
        where: { id: { in: grants.map((g) => g.roleId) } },
        include: { permissions: { include: { permission: true } } },
      });
      const permissions = new Set(roles.flatMap((r) => r.permissions.map((rp) => rp.permission.code)));
      if (staffMeta.permission && !permissions.has(staffMeta.permission)) throw Errors.forbidden();
      req.staff = { roles: roles.map((r) => r.code), permissions };
      return true;
    }

    // Org scope. Anything outside the caller's memberships is 404 (SPEC-03), never a hint that it exists.
    const headerOrg = req.headers['x-org-id'];
    const paramOrg = (req.params as Record<string, string>).orgId;
    const orgId = typeof headerOrg === 'string' ? headerOrg : undefined;
    if (!orgId || !UUID_RE.test(orgId)) throw Errors.notFound();
    if (paramOrg !== undefined && paramOrg !== orgId) throw Errors.notFound();

    const membership = await this.prisma.organizationMember.findFirst({
      where: { orgId, userId: req.auth.userId, status: 'active', removedAt: null },
      include: { org: true },
    });
    if (!membership) throw Errors.notFound();
    const role = await this.prisma.role.findUnique({
      where: { id: membership.roleId },
      include: { permissions: { include: { permission: true } } },
    });
    const permissions = new Set(role?.permissions.map((rp) => rp.permission.code) ?? []);
    if (orgMeta!.permission && !permissions.has(orgMeta!.permission)) throw Errors.forbidden();
    req.org = {
      orgId,
      orgType: membership.org.orgType,
      roleCode: role?.code ?? 'unknown',
      permissions,
      verificationStatus: membership.org.verificationStatus,
      orgStatus: membership.org.status,
    };
    return true;
  }
}
