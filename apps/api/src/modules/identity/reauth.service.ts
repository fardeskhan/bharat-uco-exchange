import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { AuditService } from '../../platform/audit.service';
import { AppError } from '../../platform/errors';
import { MfaService } from './mfa.service';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';

/**
 * Step-up re-authentication (v3.2 §5.3, §16.5): maker-checker approvals, refunds, waivers and role changes
 * need password + TOTP at the moment of the decision, not just a 2FA-verified session.
 */
@Injectable()
export class ReauthService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mfa: MfaService) {}

  /** Password + a TOTP code whose time-step has not authenticated before (IMPL-27). Recovery codes never count here. */
  async verify(userId: string, password: string | undefined, totpCode: string | undefined, req?: AppRequest): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const passwordOk = typeof password === 'string' && (await argon2.verify(user.passwordHash, password).catch(() => false));
    // The code is consumed only after the password checks out, so a wrong password can't burn a valid code.
    const totpOk = passwordOk && user.totpEnabledAt !== null && (await this.mfa.consumeTotp(user, totpCode));
    if (!passwordOk || !totpOk) {
      await this.audit.write(this.prisma, { action: 'user.reauth_failed', resourceType: 'user', resourceId: userId }, req);
      throw new AppError(401, 'REAUTH_FAILED', 'Re-authentication failed. Enter your password and a current 6-digit code.');
    }
  }
}
