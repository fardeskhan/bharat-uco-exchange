import { Controller, Delete, Get, HttpCode, Param } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { AllowUnverified, Auth, Req } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext } from '../../platform/request';

// v3.2 §13.2: /me, /me/sessions, DELETE /me/sessions/{id}.
@Controller('me')
export class MeController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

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
      mfa_enabled: Boolean(user.totpEnabledAt),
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
