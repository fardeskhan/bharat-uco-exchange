import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CaptchaService } from '../src/platform/captcha.service';
import { AppConfig, loadConfig } from '../src/platform/config';
import { CryptoService } from '../src/platform/crypto.service';
import { SmsService } from '../src/platform/sms.service';
import { OtpService } from '../src/modules/identity/otp.service';
import { createOrg, http as api, ip, newStaff, newUser, Session, startApp, TestCtx } from './helpers';
import { testEnv } from './env';

// Mobile OTP sign-in and mobile verification (P1 brought forward; TM-I4, TM-T11). Synthetic +91 numbers only. Local HTTP
// servers stand in for Cloudflare Turnstile and MSG91, so the real request and response handling runs.

const TURNSTILE_SECRET = 'turnstile-test-secret';
let ctx: TestCtx;
let sms: SmsService;
let otp: OtpService;
let turnstile: http.Server;
let msg91: http.Server;
const msg91Calls: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
let msg91Reply: { status: number; body: unknown } = { status: 200, body: { type: 'success', message: 'req-1' } };

function listen(handler: http.RequestListener): Promise<http.Server> {
  const s = http.createServer(handler);
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
}
const url = (s: http.Server, path = '') => `http://127.0.0.1:${(s.address() as AddressInfo).port}${path}`;

/** A fresh synthetic Indian mobile number. */
function mobile(): string {
  return `+919${crypto.randomInt(100_000_000, 999_999_999)}`;
}
function lastCode(to: string): string {
  const m = [...sms.captured].reverse().find((x) => x.to === to);
  if (!m) throw new Error(`no SMS captured for ${to}`);
  return m.code;
}
/** Moves a number's challenges back in time (simulates the cooldown or an hour passing). */
async function age(m: string, seconds: number) {
  await ctx.owner.$executeRawUnsafe(`UPDATE otp_challenges SET created_at = created_at - interval '${seconds} seconds' WHERE mobile_hash = $1`, otp.mobileHash(m));
}
const otpRequest = (m: string, extra: Record<string, unknown> = { captcha_token: 'good' }, clientIp = ip()) =>
  api(ctx).post('/api/v1/auth/otp/request').set('x-test-client-ip', clientIp).send({ mobile: m, ...extra });
const otpVerify = (challenge_id: string, code: string) =>
  api(ctx).post('/api/v1/auth/otp/verify').set('x-test-client-ip', ip()).send({ challenge_id, code });

/** Gives a user a verified mobile number through the real verification endpoints. */
async function verifyMobile(s: Session, m = mobile()): Promise<string> {
  const r = await api(ctx).post('/api/v1/me/mobile/request').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
    .send({ mobile: m, captcha_token: 'good' });
  expect(r.status).toBe(202);
  const v = await api(ctx).post('/api/v1/me/mobile/verify').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
    .send({ challenge_id: r.body.challenge_id, code: lastCode(m) });
  expect(v.status).toBe(200);
  await age(m, 120); // past the resend cooldown
  return m;
}

beforeAll(async () => {
  turnstile = await listen((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const f = new URLSearchParams(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: f.get('secret') === TURNSTILE_SECRET && f.get('response') === 'good' }));
    });
  });
  msg91 = await listen((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      msg91Calls.push({ headers: req.headers, body: JSON.parse(raw || '{}') });
      res.writeHead(msg91Reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(msg91Reply.body));
    });
  });
  ctx = await startApp({ SMS_MODE: 'capture', TURNSTILE_SECRET_KEY: TURNSTILE_SECRET, TURNSTILE_VERIFY_URL: url(turnstile) });
  sms = ctx.app.get(SmsService);
  otp = ctx.app.get(OtpService);
});

afterAll(async () => {
  await ctx.close();
  await new Promise<void>((r) => turnstile.close(() => r()));
  await new Promise<void>((r) => msg91.close(() => r()));
  for (const k of ['SMS_MODE', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_VERIFY_URL']) delete process.env[k];
});

describe('Mobile verification (/me/mobile)', () => {
  it('a signed-in user verifies a number with a 6-digit code; only an HMAC of the code is stored; the audit masks the number', async () => {
    const s = await newUser(ctx, 'otpv');
    const m = mobile();
    const r = await api(ctx).post('/api/v1/me/mobile/request').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
      .send({ mobile: m, captcha_token: 'good' });
    expect(r.status).toBe(202);
    const code = lastCode(m);
    expect(code).toMatch(/^\d{6}$/);
    const row = await ctx.owner.otpChallenge.findUniqueOrThrow({ where: { id: r.body.challenge_id } });
    expect(JSON.stringify(row)).not.toContain(code);
    expect(JSON.stringify(row)).not.toContain(m.slice(3));
    expect([row.purpose, row.deliveryStatus, row.userId]).toEqual(['verify_mobile', 'captured', s.userId]);
    const v = await api(ctx).post('/api/v1/me/mobile/verify').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
      .send({ challenge_id: r.body.challenge_id, code });
    expect(v.body).toEqual({ mobile: m, mobile_verified: true });
    const me = await api(ctx).get('/api/v1/me').set('Authorization', `Bearer ${s.token}`);
    expect([me.body.mobile, me.body.mobile_verified]).toEqual([m, true]);
    const audit = await ctx.owner.auditLog.findFirstOrThrow({ where: { action: 'user.mobile_verified', resourceId: s.userId } });
    expect(JSON.stringify(audit.after)).not.toContain(m.slice(5, 10));
  });

  it("another account's number gets the same answer but no code, and cannot be verified", async () => {
    const owner = await newUser(ctx, 'otpo');
    const m = await verifyMobile(owner);
    const s = await newUser(ctx, 'otpx');
    const before = sms.captured.length;
    const r = await api(ctx).post('/api/v1/me/mobile/request').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
      .send({ mobile: m, captcha_token: 'good' });
    expect(r.status).toBe(202);
    expect(sms.captured.length).toBe(before);
    const v = await api(ctx).post('/api/v1/me/mobile/verify').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
      .send({ challenge_id: r.body.challenge_id, code: '123456' });
    expect([v.status, v.body.error.code]).toEqual([400, 'INVALID_OTP']);
  });

  it('a code issued to one user cannot be used by another', async () => {
    const a = await newUser(ctx, 'otpa');
    const b = await newUser(ctx, 'otpb');
    const m = mobile();
    const r = await api(ctx).post('/api/v1/me/mobile/request').set('Authorization', `Bearer ${a.token}`).set('x-test-client-ip', ip())
      .send({ mobile: m, captcha_token: 'good' });
    const v = await api(ctx).post('/api/v1/me/mobile/verify').set('Authorization', `Bearer ${b.token}`).set('x-test-client-ip', ip())
      .send({ challenge_id: r.body.challenge_id, code: lastCode(m) });
    expect(v.body.error.code).toBe('INVALID_OTP');
  });

  it('a provider failure is reported, not hidden (502), and the challenge cannot be used', async () => {
    const s = await newUser(ctx, 'otpf');
    const spy = vi.spyOn(sms, 'send').mockResolvedValueOnce({ status: 'failed', error: 'http_500' });
    const m = mobile();
    const r = await api(ctx).post('/api/v1/me/mobile/request').set('Authorization', `Bearer ${s.token}`).set('x-test-client-ip', ip())
      .send({ mobile: m, captcha_token: 'good' });
    spy.mockRestore();
    expect([r.status, r.body.error.code]).toEqual([502, 'SMS_DELIVERY_FAILED']);
    const row = await ctx.owner.otpChallenge.findFirstOrThrow({ where: { mobileHash: otp.mobileHash(m) } });
    expect([row.deliveryStatus, row.deliveryError]).toEqual(['failed', 'http_500']);
  });
});

describe('Mobile OTP sign-in (/auth/otp)', () => {
  it('Journey: verified mobile → request → code → same session as password sign-in (refresh cookie, /me, org actions)', async () => {
    const s = await newUser(ctx, 'otpl');
    const m = await verifyMobile(s);
    const r = await otpRequest(m);
    expect(r.status).toBe(202);
    expect(r.body.message).toMatch(/If this number belongs to an account/);
    expect(r.body).toMatchObject({ expires_in_s: 300, resend_after_s: 60 });
    const v = await otpVerify(r.body.challenge_id, lastCode(m));
    expect(v.status).toBe(200);
    expect(v.body.user.id).toBe(s.userId);
    const cookies = ([] as string[]).concat(v.headers['set-cookie'] ?? []);
    expect(cookies.some((c) => c.startsWith('ucoex_rt=') && /HttpOnly/i.test(c))).toBe(true);
    expect(cookies.some((c) => c.startsWith('ucoex_csrf='))).toBe(true);
    const token = v.body.access_token as string;
    expect((await api(ctx).get('/api/v1/me').set('Authorization', `Bearer ${token}`)).body.id).toBe(s.userId);
    await createOrg(ctx, { ...s, token }, 'buyer'); // an ordinary authorised action works with the OTP session
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.login_otp', actorUserId: s.userId } })).toBe(1);
    // Single use: the same code again is refused.
    expect((await otpVerify(r.body.challenge_id, lastCode(m))).body.error.code).toBe('INVALID_OTP');
  });

  it('unknown, unverified, suspended and staff numbers get the identical answer and no SMS (no enumeration)', async () => {
    const unverified = await newUser(ctx, 'otpu');
    const um = mobile();
    await ctx.owner.user.update({ where: { id: unverified.userId }, data: { mobileE164: um } }); // registered, never verified
    const suspended = await newUser(ctx, 'otps');
    const sm = await verifyMobile(suspended);
    await ctx.owner.user.update({ where: { id: suspended.userId }, data: { status: 'suspended' } });
    const staff = await newStaff(ctx, ['compliance']);
    const stm = mobile();
    await ctx.owner.user.update({ where: { id: staff.userId }, data: { mobileE164: stm, mobileVerifiedAt: new Date() } });

    const before = sms.captured.length;
    for (const m of [mobile(), um, sm, stm]) {
      const r = await otpRequest(m);
      expect(r.status).toBe(202);
      expect(Object.keys(r.body).sort()).toEqual(['challenge_id', 'expires_in_s', 'message', 'resend_after_s']);
      expect((await otpVerify(r.body.challenge_id, '000000')).body.error.code).toBe('INVALID_OTP');
    }
    expect(sms.captured.length).toBe(before);
  });

  it('wrong codes are counted; after the maximum even the right code fails; parallel guesses cannot exceed the limit', async () => {
    const s = await newUser(ctx, 'otpw');
    const m = await verifyMobile(s);
    const r = await otpRequest(m);
    const code = lastCode(m);
    const wrong = code === '000000' ? '111111' : '000000';
    const first = await otpVerify(r.body.challenge_id, wrong);
    expect([first.status, first.body.error.details.attempts_left]).toEqual([400, 4]);
    await Promise.all(Array.from({ length: 8 }, () => otpVerify(r.body.challenge_id, wrong)));
    const row = await ctx.owner.otpChallenge.findUniqueOrThrow({ where: { id: r.body.challenge_id } });
    expect(row.attempts).toBe(5);
    expect((await otpVerify(r.body.challenge_id, code)).body.error.code).toBe('INVALID_OTP');
  });

  it('an expired code fails; a new request supersedes the previous code', async () => {
    const s = await newUser(ctx, 'otpe');
    const m = await verifyMobile(s);
    const r1 = await otpRequest(m);
    const c1 = lastCode(m);
    await ctx.owner.otpChallenge.update({ where: { id: r1.body.challenge_id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await otpVerify(r1.body.challenge_id, c1)).body.error.code).toBe('INVALID_OTP');

    await age(m, 120);
    const r2 = await otpRequest(m);
    const c2 = lastCode(m);
    await age(m, 120);
    const r3 = await otpRequest(m);
    const c3 = lastCode(m);
    expect((await otpVerify(r2.body.challenge_id, c2)).body.error.code).toBe('INVALID_OTP'); // superseded by r3
    expect((await otpVerify(r3.body.challenge_id, c3)).status).toBe(200);
  });

  it('resend cooldown, then the CAPTCHA after 2 requests (fail closed), then the hourly cap per number', async () => {
    const m = mobile(); // unknown number: the limits apply identically
    expect((await otpRequest(m, {})).status).toBe(202);
    const again = await otpRequest(m, {});
    expect([again.status, again.body.error.code]).toEqual([429, 'OTP_COOLDOWN']);
    expect(again.body.error.details.retry_after_s).toBeGreaterThan(50);
    await age(m, 120);
    expect((await otpRequest(m, {})).status).toBe(202); // second request: no CAPTCHA yet
    await age(m, 120);
    const noToken = await otpRequest(m, {});
    expect([noToken.status, noToken.body.error.code, noToken.body.error.details]).toEqual([400, 'CAPTCHA_REQUIRED', { captcha_required: true }]);
    expect((await otpRequest(m, { captcha_token: 'bad' })).body.error.code).toBe('CAPTCHA_FAILED');
    expect((await otpRequest(m, { captcha_token: 'good' })).status).toBe(202);
    await age(m, 120);
    expect((await otpRequest(m)).status).toBe(202);
    await age(m, 120);
    expect((await otpRequest(m)).status).toBe(202); // 5 in the hour
    await age(m, 120);
    const capped = await otpRequest(m);
    expect([capped.status, capped.body.error.code]).toEqual([429, 'OTP_RATE_LIMITED']);
  });

  it('per-IP cap across different numbers', async () => {
    const clientIp = ip();
    const ipHash = ctx.app.get(CryptoService).identifierHash('ip', clientIp);
    const rows = Array.from({ length: 20 }, () => ({ id: crypto.randomUUID(), purpose: 'login', mobileHash: otp.mobileHash(mobile()),
      ipHash, maxAttempts: 5, expiresAt: new Date(Date.now() + 300_000), deliveryStatus: 'not_sent' }));
    await ctx.owner.otpChallenge.createMany({ data: rows });
    const r = await otpRequest(mobile(), { captcha_token: 'good' }, clientIp);
    expect([r.status, r.body.error.code]).toEqual([429, 'OTP_RATE_LIMITED']);
  });

  it('an account suspended after the code was sent cannot sign in with it', async () => {
    const s = await newUser(ctx, 'otpz');
    const m = await verifyMobile(s);
    const r = await otpRequest(m);
    await ctx.owner.user.update({ where: { id: s.userId }, data: { status: 'suspended' } });
    expect((await otpVerify(r.body.challenge_id, lastCode(m))).body.error.code).toBe('INVALID_OTP');
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.login_otp_refused', resourceId: s.userId } })).toBe(1);
  });

  it('only Indian (+91) numbers and 6-digit codes are accepted', async () => {
    expect((await otpRequest('+447700900123')).status).toBe(400);
    expect((await otpRequest('+915123456789')).status).toBe(400); // Indian mobiles start 6–9
    expect((await otpVerify(crypto.randomUUID(), '12345')).status).toBe(400);
  });

  it('capture mode outside local/test refuses with 503 instead of pretending to send', async () => {
    const spy = vi.spyOn(sms, 'canDeliver').mockReturnValueOnce(false);
    const r = await otpRequest(mobile());
    spy.mockRestore();
    expect([r.status, r.body.error.code]).toEqual([503, 'SMS_UNAVAILABLE']);
    const staging = new SmsService({ APP_ENV: 'staging', SMS_MODE: 'capture' } as AppConfig);
    expect(staging.canDeliver()).toBe(false);
  });

  it('password sign-in is unchanged for an account with a verified mobile', async () => {
    const s = await newUser(ctx, 'otpp');
    await verifyMobile(s);
    const r = await api(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email: s.email, password: 'correct-horse-battery-9' });
    expect(r.status).toBe(200);
  });
});

describe('SMS provider (MSG91) and CAPTCHA services', () => {
  const base = () => ({ ...testEnv(), SMS_MODE: 'msg91', MSG91_AUTH_KEY: 'msg91-test-auth-key', MSG91_TEMPLATE_ID: 'tmpl0123456789' });

  it('MSG91 success: Flow API request shape, auth header, and the provider request id', async () => {
    msg91Reply = { status: 200, body: { type: 'success', message: 'req-abc' } };
    const svc = new SmsService(loadConfig({ ...base(), MSG91_API_URL: url(msg91, '/api/v5/flow') } as never));
    const r = await svc.send({ to: '+919812345678', code: '482913', purpose: 'login' });
    expect(r).toEqual({ status: 'sent', requestId: 'req-abc' });
    const call = msg91Calls.at(-1)!;
    expect(call.headers['authkey']).toBe('msg91-test-auth-key');
    expect(call.body).toEqual({ template_id: 'tmpl0123456789', short_url: '0', recipients: [{ mobiles: '919812345678', otp: '482913' }] });
  });

  it('MSG91 rejection and network failure are "failed", never "sent"', async () => {
    msg91Reply = { status: 400, body: { type: 'error', message: 'Invalid template for 919812345678' } };
    const svc = new SmsService(loadConfig({ ...base(), MSG91_API_URL: url(msg91, '/api/v5/flow') } as never));
    expect(await svc.send({ to: '+919812345678', code: '111111', purpose: 'login' })).toEqual({ status: 'failed', error: 'http_400:error' });
    msg91Reply = { status: 200, body: { type: 'success' } }; // no request id
    expect((await svc.send({ to: '+919812345678', code: '111111', purpose: 'login' })).status).toBe('failed');
    const down = new SmsService(loadConfig({ ...base(), MSG91_API_URL: 'http://127.0.0.1:9/api/v5/flow' } as never));
    expect(await down.send({ to: '+919812345678', code: '111111', purpose: 'login' })).toEqual({ status: 'failed', error: 'network_error' });
  });

  it('configuration: msg91 needs its key and template; CAPTCHA without a secret fails closed', async () => {
    expect(() => loadConfig({ ...base(), MSG91_AUTH_KEY: '' } as never)).toThrow(/MSG91_AUTH_KEY/);
    const noSecret = new CaptchaService(loadConfig({ ...testEnv(), TURNSTILE_SECRET_KEY: '' } as never));
    expect(await noSecret.verify('good', '10.0.0.1')).toBe(false);
  });
});
