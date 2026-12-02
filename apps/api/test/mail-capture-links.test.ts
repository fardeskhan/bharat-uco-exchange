import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfig, loadConfig } from '../src/platform/config';
import { MailService, maskEmail } from '../src/platform/mail.service';
import { testEnv } from './env';
import { http, ip, register, startApp, TestCtx, uniqueEmail } from './helpers';

// MAIL_CAPTURE_LOG_LINKS: a staging-only, explicit opt-in that writes the e-mail verification and password-reset links of a
// capture-mode deployment to the server log. Everything else about the tokens (single use, expiry, flow) is unchanged.

const SYNTH_PEM = '-----BEGIN KEY-----\nsynthetic-test-only\n-----END KEY-----';
// Every setting that staging validates is pinned here: other suites in the same test process leave values such as
// ACADEMY_GATEWAY_MODE=capture in process.env (startApp exports its overrides), and loadConfig reads process.env.
const stagingBase = () => ({ ...testEnv(), APP_ENV: 'staging', MAIL_MODE: 'capture', SMS_MODE: 'capture', WEB_ORIGIN: 'https://staging-web.example.test',
  JWT_PRIVATE_KEY_PEM: SYNTH_PEM, JWT_PUBLIC_KEY_PEM: SYNTH_PEM, ENFORCE_COUNSEL_CONFIRMATION: 'true',
  ACADEMY_GATEWAY_MODE: 'off', ACADEMY_ALLOW_UNAPPROVED_TERMS: 'false', MAIL_CAPTURE_LOG_LINKS: 'false' });

describe('MAIL_CAPTURE_LOG_LINKS configuration', () => {
  it('is off by default and accepted on staging with MAIL_MODE=capture', () => {
    expect(loadConfig(stagingBase() as never).MAIL_CAPTURE_LOG_LINKS).toBe('false');
    expect(loadConfig({ ...stagingBase(), MAIL_CAPTURE_LOG_LINKS: 'true' } as never).MAIL_CAPTURE_LOG_LINKS).toBe('true');
  });

  it('is refused in production, by name', () => {
    expect(() => loadConfig({ ...stagingBase(), APP_ENV: 'production', MAIL_CAPTURE_LOG_LINKS: 'true' } as never))
      .toThrow(/MAIL_CAPTURE_LOG_LINKS is refused in production/);
  });

  it('is refused outside staging and with any mail mode other than capture', () => {
    for (const env of ['local', 'test']) {
      expect(() => loadConfig({ ...stagingBase(), APP_ENV: env, MAIL_CAPTURE_LOG_LINKS: 'true' } as never))
        .toThrow(/allowed only with APP_ENV=staging and MAIL_MODE=capture/);
    }
    expect(() => loadConfig({ ...stagingBase(), MAIL_MODE: 'resend', RESEND_API_KEY: 're_synthetic_key_12345',
      MAIL_FROM: 'Bharat UCO Exchange <no-reply@mail.example.in>', MAIL_CAPTURE_LOG_LINKS: 'true' } as never))
      .toThrow(/allowed only with APP_ENV=staging and MAIL_MODE=capture/);
    expect(() => loadConfig({ ...stagingBase(), MAIL_CAPTURE_LOG_LINKS: 'yes' } as never)).toThrow(/must be true or false/);
  });
});

describe('MailService capture-mode link logging', () => {
  const to = 'synthetic.demo@example.test';
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;
  const service = (flag: 'true' | 'false', appEnv = 'staging') =>
    new MailService({ ...loadConfig(stagingBase() as never), APP_ENV: appEnv, MAIL_CAPTURE_LOG_LINKS: flag } as AppConfig, null as never, null as never);
  const lines = () => [...warn.mock.calls, ...log.mock.calls].map((c) => String(c[0]));

  beforeAll(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => { warn.mockClear(); log.mockClear(); });
  afterAll(() => { warn.mockRestore(); log.mockRestore(); });

  it('staging, enabled: logs only the verification and reset links, with a masked address', async () => {
    const m = service('true');
    // Extra fields stand in for anything sensitive a caller might add: they must never reach the log.
    await m.send({ to, template: 'verify_email', data: { token: 'tok-verify-123', password: 'NEVER-LOG-ME', secret: 'NEVER-LOG-ME' } });
    await m.send({ to, template: 'password_reset', data: { token: 'tok/reset+456' } });
    await m.send({ to, template: 'account_locked', data: { until: '2026-12-02T00:00:00.000Z' } });
    await m.send({ to, template: 'password_changed', data: {} });
    const out = lines();
    expect(out).toEqual([
      `[capture-link] template=verify_email to=s***@example.test link=https://staging-web.example.test/verify-email?token=tok-verify-123`,
      `[capture-link] template=password_reset to=s***@example.test link=https://staging-web.example.test/reset-password?token=tok%2Freset%2B456`,
    ]);
    const all = out.join('\n');
    expect(all).not.toContain(to);
    expect(all).not.toContain('NEVER-LOG-ME');
    expect(all).not.toMatch(/until=|data=|password=/);
    expect(m.captured).toHaveLength(4); // capture behaviour itself is unchanged
  });

  it('staging, disabled (default): logs nothing', async () => {
    const m = service('false');
    await m.send({ to, template: 'verify_email', data: { token: 'tok-verify-123' } });
    await m.send({ to, template: 'password_reset', data: { token: 'tok-reset-456' } });
    expect(lines()).toEqual([]);
    expect(m.captured).toHaveLength(2);
  });

  it('the flag has no effect outside staging (defence in depth beyond loadConfig)', async () => {
    const m = service('true', 'test');
    await m.send({ to, template: 'verify_email', data: { token: 'tok-verify-123' } });
    expect(lines()).toEqual([]);
  });

  it('masks addresses', () => {
    expect(maskEmail('synthetic.demo@example.test')).toBe('s***@example.test');
    expect(maskEmail('a@b.c')).toBe('a***@b.c');
    expect(maskEmail('not-an-address')).toBe('***');
  });
});

describe('E-mail verification tokens are unchanged: single use and expiry', () => {
  let ctx: TestCtx;
  beforeAll(async () => { ctx = await startApp(); });
  afterAll(async () => { await ctx.close(); });
  const verify = (token: string) => http(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token });
  const userOf = (email: string) => ctx.owner.user.findUniqueOrThrow({ where: { email } });

  it('a verification link works once; reusing it is refused', async () => {
    const email = await register(ctx, uniqueEmail('capture-reuse'), false);
    const token = ctx.mail.lastTo(email, 'verify_email')!.data.token;
    expect((await verify(token)).status).toBe(200);
    const again = await verify(token);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_TOKEN');
    expect((await userOf(email)).emailVerifiedAt).not.toBeNull();
  });

  it('an expired verification link is refused and the account stays unverified', async () => {
    const email = await register(ctx, uniqueEmail('capture-expiry'), false);
    const token = ctx.mail.lastTo(email, 'verify_email')!.data.token;
    const user = await userOf(email);
    await ctx.owner.userToken.updateMany({ where: { userId: user.id, purpose: 'verify_email' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await verify(token);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_TOKEN');
    expect((await userOf(email)).emailVerifiedAt).toBeNull();
  });
});
