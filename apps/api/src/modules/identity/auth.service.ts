import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import * as argon2 from 'argon2';
import type { Response } from 'express';
import { authenticator } from 'otplib';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { CryptoService } from '../../platform/crypto.service';
import { AppError, Errors } from '../../platform/errors';
import { MailService } from '../../platform/mail.service';
import { PrismaService } from '../../platform/prisma.service';
import { RateLimitService } from '../../platform/rate-limit.service';
import { AppRequest, clientIp } from '../../platform/request';
import { ACCESS_TOKEN_TTL_SECONDS, TokenService } from '../../platform/token.service';
import { MfaService } from './mfa.service';
import { OtpService } from './otp.service';

export const REFRESH_COOKIE = 'ucoex_rt';
export const CSRF_COOKIE = 'ucoex_csrf';
const REFRESH_PATH = '/api/v1/auth';
const PARTICIPANT_SESSION_MS = 14 * 24 * 3600 * 1000;
const STAFF_SESSION_MS = 8 * 3600 * 1000; // admin sessions last at most 8 hours (§16.5)
const VERIFY_TOKEN_MS = 24 * 3600 * 1000;
const RESET_TOKEN_MS = 30 * 60 * 1000; // §16.5
const MFA_CHALLENGE_MS = 5 * 60 * 1000;
const LOCK_AFTER = 5; // §11.1, §16.5
const ARGON_OPTS = { type: argon2.argon2id } as const;
export const MOBILE_TAKEN_MESSAGE =
  'This mobile number is already registered. Please use a different mobile number or sign in to your existing account.';

/** A unique-constraint violation (P2002) on one of the named indexes or fields. The users.mobile_e164 index is a partial
 *  index created in SQL, so Prisma may name it in the error metadata or only in the message; both are checked. */
function isUniqueViolation(e: unknown, needles: string[]): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const where = `${JSON.stringify(e.meta ?? {})} ${e.message}`;
    return needles.some((n) => where.includes(n));
  }
  if (e instanceof Prisma.PrismaClientUnknownRequestError) {
    return e.message.includes('23505') && needles.some((n) => e.message.includes(n));
  }
  return false;
}
// Used to equalise timing when the email doesn't exist.
const DUMMY_HASH_PROMISE = argon2.hash('ucoex-timing-equaliser', ARGON_OPTS);

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: { id: string; email: string; name: string; status: string; email_verified: boolean };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly mfa: MfaService,
    private readonly otp: OtpService,
    private readonly limiter: RateLimitService,
  ) {}

  // ───────── Mobile OTP sign-in (P1 brought forward; TM-I4, TM-T11) ─────────

  /**
   * Who may receive a sign-in code: an account whose mobile number is verified, that password sign-in would also admit (not
   * suspended, closed or inside a lockout), and that is not COSMY Group staff (staff sign in with password + TOTP only).
   */
  private async otpLoginEligible(user: { id: string; status: string; lockedUntil: Date | null; mobileE164: string | null;
    mobileVerifiedAt: Date | null } | null, now: Date): Promise<boolean> {
    if (!user || !user.mobileE164 || !user.mobileVerifiedAt) return false;
    if (user.status === 'suspended' || user.status === 'closed') return false;
    if (user.lockedUntil && user.lockedUntil > now) return false;
    return !(await this.isStaff(user.id));
  }

  /** POST /auth/otp/request: same answer for every well-formed number; a code is sent only to an eligible account. */
  async requestLoginOtp(mobile: string, captchaToken: string | undefined, req: AppRequest) {
    const user = await this.prisma.user.findFirst({ where: { mobileE164: mobile, mobileVerifiedAt: { not: null } } });
    const eligible = await this.otpLoginEligible(user, new Date());
    const r = await this.otp.request('login', mobile, eligible && user ? { userId: user.id } : null, captchaToken, req);
    return { challenge_id: r.challenge_id, expires_in_s: r.expires_in_s, resend_after_s: r.resend_after_s };
  }

  /** POST /auth/otp/verify: a correct code starts the same session as a password sign-in (participants never need TOTP). */
  async loginWithOtp(challengeId: string, code: string, req: AppRequest, res: Response): Promise<TokenResponse> {
    const c = await this.otp.verify('login', challengeId, code, req);
    const now = new Date();
    const user = await this.prisma.user.findUnique({ where: { id: c.userId } });
    // Re-check at sign-in time: the account may have been suspended, become staff, or changed its number since the code went out.
    if (!user || !(await this.otpLoginEligible(user, now)) || this.otp.mobileHash(user.mobileE164!) !== c.mobileHash) {
      await this.audit.write(this.prisma, { action: 'user.login_otp_refused', resourceType: 'user', resourceId: c.userId, actorUserId: c.userId,
        reason: 'not eligible at verification' }, req);
      throw new AppError(400, 'INVALID_OTP', 'The code is incorrect or has expired. Request a new code if needed.');
    }
    if (user.status === 'locked') {
      // §11.1 locked → active when the backoff has expired (the same transition as password sign-in).
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { status: 'active', lockedUntil: null } });
        await this.audit.write(tx, { action: 'user.unlocked', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
          before: { status: 'locked' }, after: { status: 'active' }, reason: 'backoff expired' }, req);
      });
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: now } });
    return this.startSession(user.id, false, null, req, res, 'user.login_otp');
  }

  // ───────── Registration and email verification ─────────

  async register(input: { email: string; password: string; name: string; mobile?: string;
    consents: { purpose: string; notice_version: string }[] }, req: AppRequest): Promise<void> {
    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      // F-01: no second account, generic response, and the existing owner is told.
      await this.mail.send({ to: existing.email, template: 'account_exists', data: {} });
      await this.audit.write(this.prisma, { action: 'user.register_duplicate', resourceType: 'user', resourceId: existing.id }, req);
      return;
    }
    const passwordHash = await argon2.hash(input.password, ARGON_OPTS);
    const token = this.crypto.randomToken();
    try {
      await this.createRegisteredUser(input, passwordHash, token, req);
    } catch (e) {
      // The database constraints decide, so two simultaneous registrations are handled as safely as sequential ones.
      if (isUniqueViolation(e, ['users_mobile_e164_key', 'mobile_e164'])) {
        throw Errors.conflict('MOBILE_ALREADY_EXISTS', MOBILE_TAKEN_MESSAGE);
      }
      if (isUniqueViolation(e, ['users_email_key', '"email"'])) {
        // A simultaneous registration for the same email won the race: the same generic outcome as F-01 (SPEC-12).
        const winner = await this.prisma.user.findUnique({ where: { email: input.email } });
        if (winner) {
          await this.mail.send({ to: winner.email, template: 'account_exists', data: {} });
          await this.audit.write(this.prisma, { action: 'user.register_duplicate', resourceType: 'user', resourceId: winner.id }, req);
          return;
        }
      }
      throw e;
    }
    await this.mail.send({ to: input.email, template: 'verify_email', data: { token } });
  }

  private async createRegisteredUser(input: { email: string; password: string; name: string; mobile?: string;
    consents: { purpose: string; notice_version: string }[] }, passwordHash: string, token: string, req: AppRequest): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: input.email, name: input.name, mobileE164: input.mobile ?? null, passwordHash },
      });
      if (input.consents.length) {
        await tx.consent.createMany({
          data: input.consents.map((c) => ({ userId: user.id, purpose: c.purpose, noticeVersion: c.notice_version })),
        });
      }
      await tx.userToken.create({
        data: { userId: user.id, purpose: 'verify_email', tokenHash: this.crypto.sha256(token),
          expiresAt: new Date(Date.now() + VERIFY_TOKEN_MS) },
      });
      await this.audit.write(tx, { action: 'user.registered', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
        after: { email: user.email, name: user.name, consents: input.consents } }, req);
    });
  }

  async verifyEmail(token: string, req: AppRequest): Promise<void> {
    const row = await this.prisma.userToken.findUnique({ where: { tokenHash: this.crypto.sha256(token) } });
    if (!row || row.purpose !== 'verify_email' || row.usedAt || row.expiresAt < new Date()) {
      throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired.');
    }
    await this.prisma.$transaction(async (tx) => {
      const used = await tx.userToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired.');
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId } });
      // §11.1 pending_verification → active. Other states keep their status; the email is still marked verified.
      await tx.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: user.emailVerifiedAt ?? new Date(), status: user.status === 'pending_verification' ? 'active' : user.status },
      });
      await this.audit.write(tx, { action: 'user.email_verified', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
        before: { status: user.status }, after: { status: user.status === 'pending_verification' ? 'active' : user.status } }, req);
    });
  }

  // ───────── Login, lockout, MFA ─────────

  async login(email: string, password: string, req: AppRequest, res: Response): Promise<TokenResponse | { mfa_required: true; challenge_id: string }> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      await argon2.verify(await DUMMY_HASH_PROMISE, password).catch(() => false);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (user.status === 'suspended' || user.status === 'closed') {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    const now = new Date();
    if (user.lockedUntil && user.lockedUntil > now) {
      throw new AppError(403, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later or reset your password.');
    }
    if (user.status === 'locked') {
      // §11.1 locked → active when the backoff has expired.
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { status: 'active', lockedUntil: null } });
        await this.audit.write(tx, { action: 'user.unlocked', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
          before: { status: 'locked' }, after: { status: 'active' }, reason: 'backoff expired' }, req);
      });
      user.status = 'active';
    }

    const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
    if (!ok) {
      const fails = user.failedLoginCount + 1;
      if (fails >= LOCK_AFTER) {
        const minutes = Math.min(2 ** (fails - LOCK_AFTER), 60); // exponential backoff
        const lockedUntil = new Date(now.getTime() + minutes * 60_000);
        await this.prisma.$transaction(async (tx) => {
          await tx.user.update({ where: { id: user.id }, data: { failedLoginCount: fails, lockedUntil,
            status: user.status === 'active' ? 'locked' : user.status } });
          await this.audit.write(tx, { action: 'user.locked', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
            before: { status: user.status }, after: { status: user.status === 'active' ? 'locked' : user.status, locked_until: lockedUntil },
            reason: `${fails} failed login attempts` }, req);
        });
        await this.mail.send({ to: user.email, template: 'account_locked', data: { until: lockedUntil.toISOString() } });
      } else {
        await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: fails } });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now } });
    const isStaff = await this.isStaff(user.id);
    if (isStaff && user.totpEnabledAt) {
      const challenge = this.crypto.randomToken();
      await this.prisma.userToken.create({ data: { userId: user.id, purpose: 'mfa_challenge',
        tokenHash: this.crypto.sha256(challenge), expiresAt: new Date(Date.now() + MFA_CHALLENGE_MS) } });
      return { mfa_required: true, challenge_id: challenge };
    }
    return this.startSession(user.id, isStaff, null, req, res, 'user.login');
  }

  /** Second sign-in step: a TOTP code (single use per time-step, IMPL-27) or a single-use recovery code (IMPL-28). */
  async verifyMfa(challengeId: string, factor: { code?: string; recovery_code?: string }, req: AppRequest, res: Response): Promise<TokenResponse> {
    const row = await this.prisma.userToken.findUnique({ where: { tokenHash: this.crypto.sha256(challengeId) } });
    if (!row || row.purpose !== 'mfa_challenge' || row.usedAt || row.expiresAt < new Date()) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'The sign-in step has expired. Sign in again.');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId } });
    const viaRecovery = factor.recovery_code !== undefined;
    const ok = user.totpEnabledAt !== null && (viaRecovery ? await this.mfa.consumeRecoveryCode(user.id, factor.recovery_code)
      : await this.mfa.consumeTotp(user, factor.code));
    if (!ok) {
      await this.audit.write(this.prisma, { action: 'user.mfa_failed', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
        reason: viaRecovery ? 'recovery code' : 'totp' }, req);
      throw new AppError(401, 'INVALID_MFA_CODE', 'The verification code is incorrect or was already used.');
    }
    await this.prisma.userToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    if (viaRecovery) {
      const remaining = await this.mfa.remainingRecoveryCodes(user.id);
      await this.audit.write(this.prisma, { action: 'user.mfa_recovery_code_used', resourceType: 'user', resourceId: user.id,
        actorUserId: user.id, after: { remaining } }, req);
      await this.mail.send({ to: user.email, template: 'mfa_recovery_code_used', data: { remaining: String(remaining) } });
    }
    return this.startSession(user.id, true, new Date(), req, res, viaRecovery ? 'user.login_mfa_recovery' : 'user.login_mfa');
  }

  async mfaSetup(userId: string): Promise<{ secret: string; otpauth_url: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw Errors.conflict('MFA_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    const secret = authenticator.generateSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { totpSecretEnc: this.crypto.encrypt(secret) } });
    return { secret, otpauth_url: authenticator.keyuri(user.email, 'Bharat UCO Exchange', secret) };
  }

  /** Enrolment: the confirming code is consumed (IMPL-27) and recovery codes are issued once (IMPL-28). */
  async mfaEnable(userId: string, sessionId: string, code: string, req: AppRequest): Promise<{ recovery_codes: string[] }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabledAt) throw Errors.conflict('MFA_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    // Enrolment does NOT upgrade the current (password-only) session; staff must sign in again with TOTP.
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.mfa.consumeTotp(user, code, tx))) throw new AppError(400, 'INVALID_MFA_CODE', 'The verification code is incorrect.');
      await tx.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } });
      const codes = await this.mfa.issueRecoveryCodes(tx, userId);
      await this.audit.write(tx, { action: 'user.mfa_enabled', resourceType: 'user', resourceId: userId,
        after: { recovery_codes_issued: codes.length }, reason: `enrolled from session ${sessionId}` }, req);
      return { recovery_codes: codes };
    });
  }

  /** Replace the recovery codes (step-up already verified by the caller): old unused codes are revoked. */
  async regenerateRecoveryCodes(userId: string, req: AppRequest): Promise<{ recovery_codes: string[] }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpEnabledAt) throw Errors.business('MFA_NOT_ENABLED', 'Enable two-factor authentication first.');
    return this.prisma.$transaction(async (tx) => {
      const codes = await this.mfa.issueRecoveryCodes(tx, userId);
      await this.audit.write(tx, { action: 'user.mfa_recovery_codes_regenerated', resourceType: 'user', resourceId: userId,
        after: { recovery_codes_issued: codes.length } }, req);
      return { recovery_codes: codes };
    });
  }

  // ───────── Sessions: refresh rotation with family reuse detection (§16.5, S-11) ─────────

  async refresh(req: AppRequest, res: Response): Promise<TokenResponse> {
    const rt = req.cookies?.[REFRESH_COOKIE];
    const csrfCookie = req.cookies?.[CSRF_COOKIE];
    const csrfHeader = req.headers['x-csrf-token'];
    if (!rt) throw Errors.unauthenticated();
    if (!csrfCookie || csrfHeader !== csrfCookie) throw new AppError(403, 'CSRF_FAILED', 'The request could not be verified.');

    const session = await this.prisma.userSession.findUnique({ where: { refreshHash: this.crypto.sha256(rt) } });
    if (!session) throw Errors.unauthenticated();
    if (session.revokedAt) {
      // Reuse of a rotated token: revoke the whole family.
      await this.prisma.$transaction(async (tx) => {
        await tx.userSession.updateMany({ where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: new Date(), revokeReason: 'refresh_reuse_detected' } });
        await this.audit.write(tx, { action: 'session.reuse_detected', resourceType: 'user_session', resourceId: session.familyId,
          actorUserId: session.userId, reason: 'refresh token reused; session family revoked' }, req);
      });
      this.clearCookies(res);
      throw new AppError(401, 'SESSION_REVOKED', 'Your session has ended. Sign in again.');
    }
    if (session.expiresAt < new Date()) throw Errors.unauthenticated();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    if (user.status !== 'active' && user.status !== 'pending_verification') throw Errors.unauthenticated();
    // D6: per-session renewal limit, counted after reuse detection (a replayed token still revokes the family) and before rotation
    // (a refused renewal leaves the current token valid, so the client can retry after Retry-After).
    await this.limiter.hit(`session:refresh:${session.familyId}`, this.config.RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN);

    const rotated = await this.prisma.userSession.updateMany({ where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'rotated', lastUsedAt: new Date() } });
    if (rotated.count !== 1) throw new AppError(401, 'SESSION_REVOKED', 'Your session has ended. Sign in again.');
    return this.issue(user.id, session.familyId, session.expiresAt, session.mfaVerifiedAt, req, res);
  }

  async logout(sessionId: string, req: AppRequest, res: Response): Promise<void> {
    const session = await this.prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } });
    await this.prisma.$transaction(async (tx) => {
      await tx.userSession.updateMany({ where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'logout' } });
      await this.audit.write(tx, { action: 'user.logout', resourceType: 'user_session', resourceId: session.familyId }, req);
    });
    this.clearCookies(res);
  }

  async revokeAllSessions(tx: Pick<PrismaService, 'userSession'>, userId: string, reason: string): Promise<void> {
    await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
  }

  // ───────── Password reset (§16.5: single-use hashed token, 30 minutes, revokes all sessions) ─────────

  async forgotPassword(email: string, req: AppRequest): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status === 'closed') return; // generic response either way
    const token = this.crypto.randomToken();
    await this.prisma.userToken.create({ data: { userId: user.id, purpose: 'password_reset',
      tokenHash: this.crypto.sha256(token), expiresAt: new Date(Date.now() + RESET_TOKEN_MS) } });
    await this.audit.write(this.prisma, { action: 'user.password_reset_requested', resourceType: 'user', resourceId: user.id }, req);
    await this.mail.send({ to: user.email, template: 'password_reset', data: { token } });
  }

  async resetPassword(token: string, password: string, req: AppRequest): Promise<void> {
    const row = await this.prisma.userToken.findUnique({ where: { tokenHash: this.crypto.sha256(token) } });
    if (!row || row.purpose !== 'password_reset' || row.usedAt || row.expiresAt < new Date()) {
      throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired.');
    }
    const passwordHash = await argon2.hash(password, ARGON_OPTS);
    await this.prisma.$transaction(async (tx) => {
      const used = await tx.userToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired.');
      const user = await tx.user.findUniqueOrThrow({ where: { id: row.userId } });
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null, passwordChangeRequired: false,
        status: user.status === 'locked' ? 'active' : user.status } });
      await this.revokeAllSessions(tx, user.id, 'password_reset');
      await this.audit.write(tx, { action: 'user.password_reset', resourceType: 'user', resourceId: user.id, actorUserId: user.id,
        before: { status: user.status }, after: { status: user.status === 'locked' ? 'active' : user.status } }, req);
    });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: row.userId } });
    await this.mail.send({ to: user.email, template: 'password_changed', data: {} });
  }

  /**
   * POST /auth/password/change (signed in): the current password is re-checked; the new one must differ. Every other session of
   * the user is revoked (this one stays), the forced-change flag is cleared, a "password changed" notice is sent, and it is audited.
   */
  async changePassword(userId: string, sessionId: string, current: string, next: string, req: AppRequest): Promise<{ changed: true }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await argon2.verify(user.passwordHash, current).catch(() => false))) {
      throw new AppError(400, 'INVALID_CREDENTIALS', 'The current password is not correct.');
    }
    if (await argon2.verify(user.passwordHash, next).catch(() => false)) {
      throw Errors.validation({ new_password: 'Choose a password different from the current one' });
    }
    const passwordHash = await argon2.hash(next, ARGON_OPTS);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangeRequired: false } });
      await tx.userSession.updateMany({ where: { userId, revokedAt: null, NOT: { id: sessionId } }, data: { revokedAt: new Date(), revokeReason: 'password_changed' } });
      await this.audit.write(tx, { action: 'user.password_changed', resourceType: 'user', resourceId: userId, actorUserId: userId,
        before: { password_change_required: user.passwordChangeRequired }, after: { password_change_required: false, other_sessions_revoked: true } }, req);
    });
    await this.mail.send({ to: user.email, template: 'password_changed', data: {} });
    return { changed: true };
  }

  // ───────── helpers ─────────

  private async isStaff(userId: string): Promise<boolean> {
    const n = await this.prisma.platformStaffRole.count({
      where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    return n > 0;
  }

  private async startSession(userId: string, isStaff: boolean, mfaVerifiedAt: Date | null, req: AppRequest, res: Response,
    action: string): Promise<TokenResponse> {
    const expiresAt = new Date(Date.now() + (isStaff ? STAFF_SESSION_MS : PARTICIPANT_SESSION_MS));
    const familyId = randomUUID();
    const out = await this.issue(userId, familyId, expiresAt, mfaVerifiedAt, req, res);
    await this.audit.write(this.prisma, { action, resourceType: 'user_session', resourceId: familyId, actorUserId: userId }, req);
    return out;
  }

  private async issue(userId: string, familyId: string, expiresAt: Date, mfaVerifiedAt: Date | null, req: AppRequest,
    res: Response): Promise<TokenResponse> {
    const refresh = this.crypto.randomToken();
    const session = await this.prisma.userSession.create({
      data: { userId, familyId, refreshHash: this.crypto.sha256(refresh), ip: clientIp(req),
        uaHash: this.crypto.uaHash(req.headers['user-agent']), expiresAt, mfaVerifiedAt, lastUsedAt: new Date() },
    });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const access = await this.tokens.signAccess(userId, session.id);
    const csrf = this.crypto.randomToken(18);
    const secure = this.config.APP_ENV !== 'test';
    res.cookie(REFRESH_COOKIE, refresh, { httpOnly: true, secure, sameSite: 'strict', path: REFRESH_PATH, expires: expiresAt });
    res.cookie(CSRF_COOKIE, csrf, { httpOnly: false, secure, sameSite: 'strict', path: '/', expires: expiresAt });
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      user: { id: user.id, email: user.email, name: user.name, status: user.status, email_verified: Boolean(user.emailVerifiedAt) },
    };
  }

  private clearCookies(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
    res.clearCookie(CSRF_COOKIE, { path: '/' });
  }
}
