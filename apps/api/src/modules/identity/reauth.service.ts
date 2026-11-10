import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { authenticator } from 'otplib';
import { AuditService } from '../../platform/audit.service';
import { CryptoService } from '../../platform/crypto.service';
import { AppError } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';

/**
 * Step-up re-authentication (v3.2 §5.3, §16.5): maker-checker approvals, refunds, waivers and role changes
 * need password + TOTP at the moment of the decision, not just a 2FA-verified session.
 */
@Injectable()
export class ReauthService {
  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly audit: AuditService) {}

  async verify(userId: string, password: string | undefined, totpCode: string | undefined, req?: AppRequest): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const passwordOk = typeof password === 'string' && (await argon2.verify(user.passwordHash, password).catch(() => false));
    const totpOk = Boolean(user.totpEnabledAt && user.totpSecretEnc && typeof totpCode === 'string'
      && authenticator.check(totpCode, this.crypto.decrypt(user.totpSecretEnc)));
    if (!passwordOk || !totpOk) {
      await this.audit.write(this.prisma, { action: 'user.reauth_failed', resourceType: 'user', resourceId: userId }, req);
      throw new AppError(401, 'REAUTH_FAILED', 'Re-authentication failed. Enter your password and a current 6-digit code.');
    }
  }
}
