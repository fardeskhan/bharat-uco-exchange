import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { authenticator } from 'otplib';
import { CryptoService } from '../../platform/crypto.service';
import { PrismaService, Tx } from '../../platform/prisma.service';

type Db = Tx | PrismaService;
const STEP_SECONDS = 30; // otplib authenticator default
export const RECOVERY_CODE_COUNT = 10;
// Crockford-style alphabet without look-alikes (0/O, 1/I/L, U): 30 symbols, 10 per code ≈ 49 bits, single use, HMAC-stored.
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/**
 * Staff second factor (v3.2 §16.5, TM-A1).
 * IMPL-27: a TOTP code authenticates at most once — it is accepted only if its time-step is strictly newer than the last
 *          step that authenticated this user (atomic conditional update), for sign-in, enrolment and step-up alike.
 * IMPL-28: single-use recovery codes, generated with a CSPRNG and stored only as a peppered HMAC.
 */
@Injectable()
export class MfaService {
  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService) {}

  /** True only for a valid code whose time-step has not authenticated before; records that step. */
  async consumeTotp(user: { id: string; totpSecretEnc: string | null }, code: string | undefined, db: Db = this.prisma): Promise<boolean> {
    if (!user.totpSecretEnc || typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    const delta = authenticator.checkDelta(code, this.crypto.decrypt(user.totpSecretEnc));
    if (delta === null) return false;
    const step = BigInt(Math.floor(Date.now() / 1000 / STEP_SECONDS) + delta);
    const updated = await db.$executeRaw`
      UPDATE users SET totp_last_step = ${step} WHERE id = ${user.id}::uuid AND (totp_last_step IS NULL OR totp_last_step < ${step})`;
    return updated === 1;
  }

  private normalise(code: string): string {
    return code.replace(/[\s-]/g, '').toUpperCase();
  }

  private hash(code: string): string {
    return this.crypto.identifierHash('mfa_recovery', this.normalise(code));
  }

  /** Revokes every unused code of the user and issues a fresh set. The plaintext is returned once and never stored. */
  async issueRecoveryCodes(tx: Tx, userId: string): Promise<string[]> {
    await tx.userRecoveryCode.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    const codes: string[] = [];
    while (codes.length < RECOVERY_CODE_COUNT) {
      const raw = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
      if (!codes.includes(code)) codes.push(code);
    }
    await tx.userRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: this.hash(c) })) });
    return codes;
  }

  /** Single use: true only if this unused, unrevoked code belongs to the user; marks it used atomically. */
  async consumeRecoveryCode(userId: string, code: string | undefined, db: Db = this.prisma): Promise<boolean> {
    if (typeof code !== 'string' || this.normalise(code).length !== 10) return false;
    const r = await db.userRecoveryCode.updateMany({ where: { userId, codeHash: this.hash(code), usedAt: null, revokedAt: null },
      data: { usedAt: new Date() } });
    return r.count === 1;
  }

  async remainingRecoveryCodes(userId: string): Promise<number> {
    return this.prisma.userRecoveryCode.count({ where: { userId, usedAt: null, revokedAt: null } });
  }

  /** Staff 2FA reset (maker-checker, SPEC-33): clears the factor, revokes recovery codes and every session. */
  async reset(tx: Tx, userId: string): Promise<void> {
    await tx.user.update({ where: { id: userId }, data: { totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null } });
    await tx.userRecoveryCode.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
