import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { CryptoService } from '../../platform/crypto.service';
import { AllowUnverified, Auth, Req } from '../../platform/decorators';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { OtpRequestBody, OtpVerifyBody } from './auth.controller';
import { OtpService } from './otp.service';

/** "+91 98•••••210": enough to recognise a number in an audit record without storing it there. */
function maskMobile(m: string | null): string | null {
  return m ? `${m.slice(0, 3)} ${m.slice(3, 5)}•••••${m.slice(-3)}` : null;
}

// v3.2 §13.2: /me, /me/sessions, DELETE /me/sessions/{id}.
@Controller('me')
export class MeController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly otp: OtpService,
    private readonly crypto: CryptoService) {}

  /**
   * Mobile verification, step 1: a code to the number the signed-in user wants on their account. A number held by another
   * account gets the same answer but no code (it cannot be verified here; the other account keeps it).
   */
  @AllowUnverified() @Post('mobile/request') @HttpCode(202)
  async requestMobileCode(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(OtpRequestBody, body);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (user.mobileE164 === b.mobile && user.mobileVerifiedAt) throw Errors.conflict('MOBILE_ALREADY_VERIFIED', 'This number is already verified on your account.');
    const other = await this.prisma.user.count({ where: { mobileE164: b.mobile, id: { not: auth.userId } } });
    const r = await this.otp.request('verify_mobile', b.mobile, other === 0 ? { userId: auth.userId } : null, b.captcha_token, req);
    if (r.delivered === 'failed') {
      throw new AppError(502, 'SMS_DELIVERY_FAILED', 'We could not send the code. Please try again in a minute.', { retry_after_s: r.resend_after_s });
    }
    return { message: 'We have sent a verification code to this number.', challenge_id: r.challenge_id, expires_in_s: r.expires_in_s,
      resend_after_s: r.resend_after_s };
  }

  /** Mobile verification, step 2: the code proves possession; the number becomes the account's verified mobile. */
  @AllowUnverified() @Post('mobile/verify') @HttpCode(200)
  async verifyMobileCode(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(OtpVerifyBody, body);
    const c = await this.otp.verify('verify_mobile', b.challenge_id, b.code, req, auth.userId);
    const mobile = this.crypto.decrypt(c.mobileEnc!);
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { mobileE164: true, mobileVerifiedAt: true } });
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: auth.userId }, data: { mobileE164: mobile, mobileVerifiedAt: new Date() } });
        await this.audit.write(tx, { action: 'user.mobile_verified', resourceType: 'user', resourceId: auth.userId,
          before: { mobile: maskMobile(before.mobileE164), verified: Boolean(before.mobileVerifiedAt) },
          after: { mobile: maskMobile(mobile), verified: true } }, req);
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw Errors.conflict('MOBILE_UNAVAILABLE', 'This number cannot be added to your account.');
      throw e;
    }
    return { mobile, mobile_verified: true };
  }

  @AllowUnverified() @Get()
  async me(@Auth() auth: AuthContext) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId: auth.userId, status: 'active', removedAt: null },
      include: { org: true },
    });
    // SPEC-50: permissions come from the live role grants (role_permissions), the same source the policy guard reads,
    // never a cached or hard-coded mapping. They guide UI visibility only; every endpoint still authorizes on its own.
    const roles = await this.prisma.role.findMany({
      where: { id: { in: memberships.map((m) => m.roleId) } },
      include: { permissions: { include: { permission: true } } },
    });
    const roleCode = new Map(roles.map((r) => [r.id, r.code]));
    const rolePerms = new Map(roles.map((r) => [r.id, r.permissions.map((rp) => rp.permission.code).sort()]));
    const staff = await this.prisma.platformStaffRole.findMany({
      where: { userId: auth.userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    const staffRoles = await this.prisma.role.findMany({ where: { id: { in: staff.map((s) => s.roleId) } } });
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      status: user.status,
      email_verified: Boolean(user.emailVerifiedAt),
      mobile: user.mobileE164,
      mobile_verified: Boolean(user.mobileE164 && user.mobileVerifiedAt),
      mfa_enabled: Boolean(user.totpEnabledAt),
      password_change_required: user.passwordChangeRequired,
      session_mfa_verified: auth.mfaVerified,
      platform_roles: staffRoles.map((r) => r.code),
      organizations: memberships.map((m) => ({
        org_id: m.orgId,
        org_type: m.org.orgType,
        legal_name: m.org.legalName,
        role: roleCode.get(m.roleId),
        my_permissions: rolePerms.get(m.roleId) ?? [],
        verification_status: m.org.verificationStatus,
        status: m.org.status,
      })),
    };
  }

  @AllowUnverified() @Get('sessions')
  async sessions(@Auth() auth: AuthContext) {
    const rows = await this.prisma.userSession.findMany({
      where: { userId: auth.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((s) => ({ id: s.familyId, created_at: s.createdAt, last_used_at: s.lastUsedAt, expires_at: s.expiresAt,
      current: s.id === auth.sessionId }));
  }

  @AllowUnverified() @Delete('sessions/:familyId') @HttpCode(200)
  async revoke(@Param('familyId') familyId: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const result = await this.prisma.$transaction(async (tx) => {
      const r = await tx.userSession.updateMany({ where: { familyId, userId: auth.userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'user_revoked' } });
      if (r.count > 0) await this.audit.write(tx, { action: 'session.revoked', resourceType: 'user_session', resourceId: familyId }, req);
      return r.count;
    });
    if (result === 0) throw Errors.notFound();
    return { status: 'revoked' };
  }
}
