import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AllowUnverified, Auth, Public, RateLimit, Req } from '../../platform/decorators';
import type { AppRequest, AuthContext } from '../../platform/request';
import { parseBody, zEmail, zMobile, zPassword } from '../../platform/validation';
import { AuthService } from './auth.service';
import { ReauthService } from './reauth.service';

const RegisterBody = z.object({
  email: zEmail,
  password: zPassword,
  name: z.string().trim().min(2).max(120),
  mobile: zMobile.optional(),
  consents: z.array(z.object({ purpose: z.string().min(1).max(64), notice_version: z.string().min(1).max(32) }).strict()).max(10).default([]),
}).strict();
const TokenBody = z.object({ token: z.string().min(10).max(200) }).strict();
const LoginBody = z.object({ email: zEmail, password: z.string().min(1).max(200) }).strict();
// Either the authenticator code or one single-use recovery code (IMPL-28), never both.
const MfaVerifyBody = z.object({ challenge_id: z.string().min(10).max(200), code: z.string().regex(/^\d{6}$/).optional(),
  recovery_code: z.string().trim().regex(/^[A-Za-z0-9-\s]{10,14}$/).optional() }).strict()
  .refine((b) => (b.code === undefined) !== (b.recovery_code === undefined), { message: 'Send either code or recovery_code' });
const StepUpBody = z.object({ password: z.string().min(1).max(200), totp_code: z.string().regex(/^\d{6}$/) }).strict();
const MfaEnableBody = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
const ForgotBody = z.object({ email: zEmail }).strict();
const ResetBody = z.object({ token: z.string().min(10).max(200), password: zPassword }).strict();
const ChangeBody = z.object({ current_password: z.string().min(1).max(200), new_password: zPassword }).strict();
// Mobile OTP: India-only numbers (+91, TM-T11); the Turnstile token is needed only past the CAPTCHA threshold.
export const OtpRequestBody = z.object({ mobile: zMobile, captcha_token: z.string().min(1).max(2048).optional() }).strict();
export const OtpVerifyBody = z.object({ challenge_id: z.string().uuid(), code: z.string().regex(/^\d{6}$/, 'The code has 6 digits') }).strict();
const GENERIC_OTP = 'If this number belongs to an account with a verified mobile number, we have sent it a sign-in code.';

const GENERIC_REGISTER = { message: 'If this email can be used, we have sent a verification link to it.' };

// v3.2 §13.2. Admin MFA is enforced on /admin routes by the policy guard.
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly reauth: ReauthService) {}

  @Public() @RateLimit('auth') @Post('register') @HttpCode(201)
  async register(@Body() body: unknown, @Req() req: AppRequest) {
    await this.auth.register(parseBody(RegisterBody, body), req);
    return GENERIC_REGISTER; // SPEC-12: no user_id, so the response is identical for new and existing emails
  }

  @Public() @RateLimit('auth') @Post('verify-email') @HttpCode(200)
  async verifyEmail(@Body() body: unknown, @Req() req: AppRequest) {
    await this.auth.verifyEmail(parseBody(TokenBody, body).token, req);
    return { status: 'verified' };
  }

  @Public() @RateLimit('auth') @Post('login') @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const b = parseBody(LoginBody, body);
    return this.auth.login(b.email, b.password, req, res);
  }

  @Public() @RateLimit('auth') @Post('mfa/verify') @HttpCode(200)
  async mfaVerify(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const b = parseBody(MfaVerifyBody, body);
    return this.auth.verifyMfa(b.challenge_id, { code: b.code, recovery_code: b.recovery_code }, req, res);
  }

  /** IMPL-28: replace recovery codes. Needs step-up (password + a fresh TOTP code); old unused codes are revoked. */
  @Post('mfa/recovery-codes') @HttpCode(200)
  async regenerateRecoveryCodes(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(StepUpBody, body);
    await this.reauth.verify(auth.userId, b.password, b.totp_code, req);
    return this.auth.regenerateRecoveryCodes(auth.userId, req);
  }

  @AllowUnverified() @Post('mfa/setup') @HttpCode(200)
  async mfaSetup(@Auth() auth: AuthContext) {
    return this.auth.mfaSetup(auth.userId);
  }

  @AllowUnverified() @Post('mfa/enable') @HttpCode(200)
  async mfaEnable(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const r = await this.auth.mfaEnable(auth.userId, auth.sessionId, parseBody(MfaEnableBody, body).code, req);
    return { status: 'enabled', recovery_codes: r.recovery_codes }; // shown once; only HMACs are stored
  }

  @Public() @RateLimit('refresh') @Post('refresh') @HttpCode(200)
  async refresh(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    return this.auth.refresh(req, res);
  }

  @AllowUnverified() @Post('logout') @HttpCode(200)
  async logout(@Auth() auth: AuthContext, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(auth.sessionId, req, res);
    return { status: 'logged_out' };
  }

  @Public() @RateLimit('auth') @Post('password/forgot') @HttpCode(202)
  async forgot(@Body() body: unknown, @Req() req: AppRequest) {
    await this.auth.forgotPassword(parseBody(ForgotBody, body).email, req);
    return { message: 'If an account exists for this email, a reset link has been sent.' };
  }

  /** Signed-in password change; the one route (besides sign-out, 2FA enrolment and own profile) open while a change is required. */
  @AllowUnverified() @RateLimit('auth') @Post('password/change') @HttpCode(200)
  async change(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(ChangeBody, body);
    return this.auth.changePassword(auth.userId, auth.sessionId, b.current_password, b.new_password, req);
  }

  @Public() @RateLimit('auth') @Post('password/reset') @HttpCode(200)
  async reset(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ResetBody, body);
    await this.auth.resetPassword(b.token, b.password, req);
    return { status: 'password_changed' };
  }

  /** Mobile OTP sign-in, step 1. The answer is the same for every well-formed number (no enumeration). */
  @Public() @RateLimit('auth') @Post('otp/request') @HttpCode(202)
  async otpRequest(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(OtpRequestBody, body);
    return { message: GENERIC_OTP, ...(await this.auth.requestLoginOtp(b.mobile, b.captcha_token, req)) };
  }

  /** Mobile OTP sign-in, step 2: the same session and refresh cookie as a password sign-in. */
  @Public() @RateLimit('auth') @Post('otp/verify') @HttpCode(200)
  async otpVerify(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const b = parseBody(OtpVerifyBody, body);
    return this.auth.loginWithOtp(b.challenge_id, b.code, req, res);
  }

  @Public() @Get('health') health() {
    return { status: 'ok' };
  }
}
