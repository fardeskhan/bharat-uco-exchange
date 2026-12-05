import { Inject, Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { CaptchaService } from '../../platform/captcha.service';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { CryptoService } from '../../platform/crypto.service';
import { AppError } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import { clientIp, type AppRequest } from '../../platform/request';
import { SmsService } from '../../platform/sms.service';

export type OtpPurpose = 'login' | 'verify_mobile';

export interface OtpRequestResult {
  challenge_id: string;
  expires_in_s: number;
  resend_after_s: number;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const GENERIC_INVALID = 'The code is incorrect or has expired. Request a new code if needed.';

/**
 * One-time codes for mobile sign-in and mobile verification (P1 brought forward; TM-I4, TM-T11).
 *
 * Request: every request writes a challenge row (eligible or not), so the answer, the cooldown and the limits are the same
 * for a registered and an unregistered number (no enumeration). Limits: one request per number per cooldown, per number per
 * hour and per day, per client IP per hour; past OTP_CAPTCHA_AFTER requests in the hour a Turnstile token is required (fail
 * closed). A new request supersedes the number's open codes. Codes come from crypto.randomInt (6 digits) and only
 * HMAC(pepper, "otp:<challenge id>:<code>") is stored.
 *
 * Verify: a code is accepted once, before expiry, within OTP_MAX_ATTEMPTS tries; each try is counted atomically before the
 * comparison (timing-safe), so parallel guesses cannot exceed the limit. Every failure has the same answer.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly sms: SmsService,
    private readonly captcha: CaptchaService,
    private readonly audit: AuditService,
  ) {}

  mobileHash(e164: string): string {
    return this.crypto.identifierHash('mobile', e164);
  }

  private codeHash(challengeId: string, code: string): string {
    return this.crypto.identifierHash('otp', `${challengeId}:${code}`);
  }

  /**
   * Issues a challenge. `target` says whether a code may be sent: for sign-in, the eligible account (or null); for mobile
   * verification, the signed-in user (or null when the number belongs to someone else). Never throws on eligibility.
   */
  async request(purpose: OtpPurpose, mobile: string, target: { userId: string } | null, captchaToken: string | undefined,
    req: AppRequest): Promise<OtpRequestResult & { delivered: 'captured' | 'sent' | 'failed' | 'not_sent' }> {
    if (!this.sms.canDeliver()) {
      throw new AppError(503, 'SMS_UNAVAILABLE', 'Sign-in with a mobile number is not available at the moment. Use your email and password.');
    }
    const now = new Date();
    const mh = this.mobileHash(mobile);
    const ip = clientIp(req);
    const ih = this.crypto.identifierHash('ip', ip);

    const latest = await this.prisma.otpChallenge.findFirst({ where: { mobileHash: mh }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    const cooldownMs = this.config.OTP_RESEND_COOLDOWN_SECONDS * 1000;
    if (latest && now.getTime() - latest.createdAt.getTime() < cooldownMs) {
      const wait = Math.ceil((cooldownMs - (now.getTime() - latest.createdAt.getTime())) / 1000);
      throw new AppError(429, 'OTP_COOLDOWN', `Please wait ${wait} seconds before requesting another code.`, { retry_after_s: wait });
    }
    const [numberHour, numberDay, ipHour] = await Promise.all([
      this.prisma.otpChallenge.count({ where: { mobileHash: mh, createdAt: { gt: new Date(now.getTime() - HOUR) } } }),
      this.prisma.otpChallenge.count({ where: { mobileHash: mh, createdAt: { gt: new Date(now.getTime() - DAY) } } }),
      this.prisma.otpChallenge.count({ where: { ipHash: ih, createdAt: { gt: new Date(now.getTime() - HOUR) } } }),
    ]);
    if (numberHour >= this.config.OTP_MAX_PER_NUMBER_PER_HOUR || numberDay >= this.config.OTP_MAX_PER_NUMBER_PER_DAY
      || ipHour >= this.config.OTP_MAX_PER_IP_PER_HOUR) {
      await this.audit.write(this.prisma, { action: 'otp.rate_limited', resourceType: 'otp', resourceId: null,
        after: { purpose, number_hour: numberHour, number_day: numberDay, ip_hour: ipHour } }, req);
      throw new AppError(429, 'OTP_RATE_LIMITED', 'Too many code requests. Try again later.');
    }
    if (Math.max(numberHour, ipHour) >= this.config.OTP_CAPTCHA_AFTER) {
      if (!captchaToken) {
        throw new AppError(400, 'CAPTCHA_REQUIRED', 'Please complete the security check, then request the code again.', { captcha_required: true });
      }
      if (!(await this.captcha.verify(captchaToken, ip))) {
        throw new AppError(400, 'CAPTCHA_FAILED', 'The security check could not be verified. Please try again.', { captcha_required: true });
      }
    }

    const id = crypto.randomUUID();
    const code = target ? crypto.randomInt(0, 1_000_000).toString().padStart(6, '0') : null;
    const expiresAt = new Date(now.getTime() + this.config.OTP_TTL_SECONDS * 1000);
    await this.prisma.$transaction(async (tx) => {
      await tx.otpChallenge.updateMany({ where: { mobileHash: mh, purpose, consumedAt: null, supersededAt: null, expiresAt: { gt: now } },
        data: { supersededAt: now } });
      await tx.otpChallenge.create({ data: { id, userId: target?.userId ?? null, purpose, mobileHash: mh,
        mobileEnc: purpose === 'verify_mobile' ? this.crypto.encrypt(mobile) : null, ipHash: ih,
        codeHash: code ? this.codeHash(id, code) : null, maxAttempts: this.config.OTP_MAX_ATTEMPTS, expiresAt,
        deliveryStatus: 'not_sent', createdAt: now } });
    });

    let delivered: 'captured' | 'sent' | 'failed' | 'not_sent' = 'not_sent';
    if (code) {
      const r = await this.sms.send({ to: mobile, code, purpose });
      delivered = r.status;
      await this.prisma.otpChallenge.update({ where: { id }, data: { deliveryStatus: r.status,
        providerRequestId: r.status === 'sent' ? r.requestId : null, deliveryError: r.status === 'failed' ? r.error.slice(0, 200) : null } });
    }
    await this.audit.write(this.prisma, { action: 'otp.requested', resourceType: 'otp_challenge', resourceId: id,
      actorUserId: req.auth?.userId ?? null, after: { purpose, code_issued: code !== null, delivery: delivered } }, req);
    return { challenge_id: id, expires_in_s: this.config.OTP_TTL_SECONDS, resend_after_s: this.config.OTP_RESEND_COOLDOWN_SECONDS, delivered };
  }

  /** Verifies and consumes a code. Returns the challenge's user and number hash; any failure is the same 400 INVALID_OTP. */
  async verify(purpose: OtpPurpose, challengeId: string, code: string, req: AppRequest, expectUserId?: string):
    Promise<{ userId: string; mobileHash: string; mobileEnc: string | null }> {
    const now = new Date();
    const fail = async (reason: string, attemptsLeft?: number): Promise<never> => {
      await this.audit.write(this.prisma, { action: 'otp.verify_failed', resourceType: 'otp_challenge',
        resourceId: /^[0-9a-f-]{36}$/.test(challengeId) ? challengeId : null, actorUserId: req.auth?.userId ?? null, after: { purpose }, reason }, req);
      throw new AppError(400, 'INVALID_OTP', GENERIC_INVALID, attemptsLeft !== undefined ? { attempts_left: attemptsLeft } : undefined);
    };
    if (!/^[0-9a-f-]{36}$/.test(challengeId) || !/^\d{6}$/.test(code)) return fail('malformed');
    const row = await this.prisma.otpChallenge.findUnique({ where: { id: challengeId } });
    if (!row || row.purpose !== purpose || !row.codeHash || !row.userId || (expectUserId && row.userId !== expectUserId)) return fail('no usable code');
    if (row.consumedAt || row.supersededAt || row.expiresAt <= now || row.deliveryStatus === 'failed') return fail('expired, used or replaced');
    // Count the try first (atomically), then compare: parallel guesses cannot exceed max_attempts.
    const counted = await this.prisma.otpChallenge.updateMany({
      where: { id: row.id, consumedAt: null, supersededAt: null, attempts: { lt: row.maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) return fail('attempts exhausted');
    const fresh = await this.prisma.otpChallenge.findUniqueOrThrow({ where: { id: row.id }, select: { attempts: true } });
    const expected = Buffer.from(row.codeHash, 'hex');
    const given = Buffer.from(this.codeHash(row.id, code), 'hex');
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
      return fail('wrong code', Math.max(0, row.maxAttempts - fresh.attempts));
    }
    const consumed = await this.prisma.otpChallenge.updateMany({ where: { id: row.id, consumedAt: null, supersededAt: null },
      data: { consumedAt: now } });
    if (consumed.count !== 1) return fail('consumed concurrently');
    return { userId: row.userId, mobileHash: row.mobileHash, mobileEnc: row.mobileEnc };
  }
}
