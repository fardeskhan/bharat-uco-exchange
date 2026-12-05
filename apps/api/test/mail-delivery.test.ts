import { createHash } from 'node:crypto';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/platform/config';
import { MAX_ATTEMPTS, MailService } from '../src/platform/mail.service';
import { renderMail } from '../src/platform/mail-templates';
import { PrismaService } from '../src/platform/prisma.service';
import { http as api, ip, PASSWORD, startApp, TestCtx, uniqueEmail } from './helpers';
import { testEnv } from './env';

// E-mail delivery through the Resend HTTP API (§16.9). A local HTTP server stands in for api.resend.com so the real
// transport code runs end to end: request shape, headers, idempotency key, response classification, retries and the
// notifications outbox. Synthetic addresses only; nothing leaves the machine.

interface Received {
  headers: http.IncomingHttpHeaders;
  body: { from: string; to: string[]; subject: string; html: string; text: string; tags: { name: string; value: string }[] };
}

const received: Received[] = [];
let replies: { status: number; body: unknown }[] = [];
let server: http.Server;
let ctx: TestCtx;
let mail: MailService;

const FROM = 'Bharat UCO Exchange <no-reply@mail.bharatuco.in>';
const KEY = 're_test_stub_key_0123456789';

function reply(status: number, body: unknown = {}) {
  replies.push({ status, body });
}

async function registerUser(email = uniqueEmail('mail')) {
  const res = await api(ctx).post('/api/v1/auth/register').set('x-test-client-ip', ip())
    .send({ email, password: PASSWORD, name: 'Synthetic Mail Tester', consents: [{ purpose: 'platform_terms', notice_version: 'test-1' }] });
  expect(res.status).toBe(201);
  return email;
}

function tokenFrom(r: Received, path: string): string {
  const m = r.body.text.match(new RegExp(`${path}\\?token=([A-Za-z0-9_\\-%]+)`));
  if (!m) throw new Error(`no ${path} link in the message`);
  return decodeURIComponent(m[1]!);
}

async function rowFor(email: string, type: string) {
  const recipientHash = createHash('sha256').update(`email:${email}`).digest('hex');
  const row = await ctx.owner.notification.findFirst({ where: { type, recipientHash }, orderBy: { createdAt: 'desc' } });
  if (!row) throw new Error(`no ${type} notification for ${email}`);
  return row;
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: JSON.parse(raw || '{}') });
      const r = replies.shift() ?? { status: 200, body: { id: `msg_${received.length}` } };
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  ctx = await startApp({ MAIL_MODE: 'resend', RESEND_API_KEY: KEY, RESEND_API_URL: `http://127.0.0.1:${port}`, MAIL_FROM: FROM });
  mail = ctx.app.get(MailService);
});

afterAll(async () => {
  await ctx.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const k of ['RESEND_API_KEY', 'RESEND_API_URL', 'MAIL_FROM']) delete process.env[k];
});

beforeEach(() => {
  received.length = 0;
  replies = [];
});

describe('E-mail delivery through Resend (§16.9)', () => {
  it('Journey A: register → verification e-mail delivered → link verifies once → login; outbox keeps no address or token', async () => {
    const email = await registerUser();
    expect(received).toHaveLength(1);
    const r = received[0]!;
    expect(r.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(r.body.from).toBe(FROM);
    expect(r.body.to).toEqual([email]);
    expect(r.body.subject).toBe('Verify your e-mail address | Bharat UCO Exchange');
    expect(r.body.tags).toEqual([{ name: 'type', value: 'verify_email' }]);
    expect(r.body.html).toContain('/verify-email?token=');
    expect(r.body.text).toContain('expires in 24 hours');

    const row = await rowFor(email, 'verify_email');
    expect(r.headers['idempotency-key']).toBe(`notification-${row.id}`);
    expect([row.status, row.attempts, row.provider, row.providerMessageId, row.payloadEnc]).toEqual(['sent', 1, 'resend', 'msg_1', null]);
    expect(row.recipientEnc).not.toContain(email);
    expect(row.sentAt).not.toBeNull();

    const token = tokenFrom(r, '/verify-email');
    expect((await api(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email, password: PASSWORD })).status).toBe(200);
    expect((await api(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token })).status).toBe(200);
    // Reused, invalid and expired tokens are refused.
    expect((await api(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token })).status).toBe(400);
    expect((await api(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token: 'x'.repeat(43) })).status).toBe(400);
    const email2 = await registerUser();
    const token2 = tokenFrom(received.at(-1)!, '/verify-email');
    const u2 = await ctx.owner.user.findUniqueOrThrow({ where: { email: email2 } });
    await ctx.owner.userToken.updateMany({ where: { userId: u2.id, purpose: 'verify_email' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await api(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token: token2 })).status).toBe(400);
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { email: email2 } })).emailVerifiedAt).toBeNull();
  });

  it('password reset e-mail carries a single-use 30-minute link; the change sends a "password changed" notice', async () => {
    const email = await registerUser();
    await api(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token: tokenFrom(received.at(-1)!, '/verify-email') });
    received.length = 0;
    expect((await api(ctx).post('/api/v1/auth/password/forgot').set('x-test-client-ip', ip()).send({ email })).status).toBe(202);
    expect(received.map((r) => r.body.tags[0]!.value)).toEqual(['password_reset']);
    expect(received[0]!.body.text).toContain('expires in 30 minutes');
    const token = tokenFrom(received[0]!, '/reset-password');
    expect((await api(ctx).post('/api/v1/auth/password/reset').set('x-test-client-ip', ip()).send({ token, password: 'another-horse-battery-7' })).status).toBe(200);
    expect(received.map((r) => r.body.tags[0]!.value)).toEqual(['password_reset', 'password_changed']);
    expect((await api(ctx).post('/api/v1/auth/password/reset').set('x-test-client-ip', ip()).send({ token, password: 'third-horse-battery-5' })).status).toBe(400);
  });

  it('a transient failure (5xx) is retried by the job with the same idempotency key, and is "sent" only after the provider accepts it', async () => {
    reply(500, { name: 'internal_server_error', message: 'synthetic outage' });
    const email = await registerUser();
    let row = await rowFor(email, 'verify_email');
    expect([row.status, row.attempts, row.lastError, row.providerMessageId]).toEqual(['queued', 1, 'http_500:internal_server_error', null]);
    expect(row.payloadEnc).not.toBeNull();
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);

    // Not due yet: the job does nothing.
    expect((await mail.runDelivery(new Date())).attempted).toBe(0);
    // Due: delivered on the second attempt with the same Idempotency-Key.
    const run = await mail.runDelivery(new Date(Date.now() + 61_000));
    expect(run).toMatchObject({ attempted: 1, sent: 1 });
    row = await rowFor(email, 'verify_email');
    expect([row.status, row.attempts, row.payloadEnc]).toEqual(['sent', 2, null]);
    expect(received[0]!.headers['idempotency-key']).toBe(received[1]!.headers['idempotency-key']);
  });

  it('a transactional (outbox) message is only delivered by the job after its transaction commits, and is retried like any other', async () => {
    const to = uniqueEmail('outbox');
    const prisma = ctx.app.get(PrismaService);
    const id = await prisma.$transaction((tx) => mail.enqueue(tx, { to, template: 'dispute_opened', data: { ref: 'ab12cd34', category: 'quantity', subject: 'deal' } }));
    expect(received).toHaveLength(0); // nothing is sent inside the business transaction
    reply(503, { name: 'service_unavailable' });
    expect(await mail.runDelivery(new Date())).toMatchObject({ attempted: 1, retrying: 1 });
    let row = await ctx.owner.notification.findUniqueOrThrow({ where: { id } });
    expect([row.status, row.attempts, row.lastError]).toEqual(['queued', 1, 'http_503:service_unavailable']);
    expect(await mail.runDelivery(new Date(Date.now() + 61_000))).toMatchObject({ attempted: 1, sent: 1 });
    row = await ctx.owner.notification.findUniqueOrThrow({ where: { id } });
    expect([row.status, row.attempts, row.payloadEnc]).toEqual(['sent', 2, null]);
    expect(received.map((r) => [r.body.to[0], r.body.tags[0]!.value, r.headers['idempotency-key']]))
      .toEqual([[to, 'dispute_opened', `notification-${id}`], [to, 'dispute_opened', `notification-${id}`]]);
    expect(received[1]!.body.subject).toBe('Dispute ab12cd34 opened | Bharat UCO Exchange');
  });

  it('a permanent rejection (422) fails at once, is never retried and keeps no payload', async () => {
    reply(422, { name: 'validation_error', message: `Invalid to field: someone@example.test` });
    const email = await registerUser();
    const row = await rowFor(email, 'verify_email');
    expect([row.status, row.attempts, row.lastError, row.payloadEnc, row.providerMessageId]).toEqual(['failed', 1, 'http_422:validation_error', null, null]);
    expect(row.lastError).not.toContain('@'); // the provider's message (which can echo the address) is never stored
    expect((await mail.runDelivery(new Date(Date.now() + 86_400_000))).attempted).toBe(0);
    // Registration itself still succeeded with the generic response; the account exists, unverified.
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).toBeNull();
  });

  it('retries are bounded: the last transient failure fails the message', async () => {
    reply(503, { name: 'service_unavailable' });
    const email = await registerUser();
    let row = await rowFor(email, 'verify_email');
    await ctx.owner.notification.update({ where: { id: row.id }, data: { attempts: MAX_ATTEMPTS - 1 } });
    reply(429, { name: 'rate_limit_exceeded' });
    expect(await mail.runDelivery(new Date(Date.now() + 4 * 3600_000))).toMatchObject({ attempted: 1, failed: 1 });
    row = await rowFor(email, 'verify_email');
    expect([row.status, row.attempts, row.lastError, row.payloadEnc]).toEqual(['failed', MAX_ATTEMPTS, 'http_429:rate_limit_exceeded;attempts_exhausted', null]);
  });

  it('a 200 without a message id is not treated as delivered', async () => {
    reply(200, {});
    const email = await registerUser();
    const row = await rowFor(email, 'verify_email');
    expect([row.status, row.lastError, row.providerMessageId]).toEqual(['queued', 'provider_response_without_id', null]);
    // Keep later sweeps in this file independent of this row.
    await ctx.owner.notification.update({ where: { id: row.id }, data: { status: 'failed', failedAt: new Date(), payloadEnc: null } });
  });

  it('two workers racing for the same message send it once (atomic claim)', async () => {
    reply(500, {});
    const email = await registerUser();
    const row = await rowFor(email, 'verify_email');
    received.length = 0;
    const later = new Date(Date.now() + 61_000);
    const results = await Promise.all([mail.deliver(row.id, later), mail.deliver(row.id, later), mail.deliver(row.id, later)]);
    expect(results.filter((r) => r === 'sent')).toHaveLength(1);
    expect(results.filter((r) => r === null)).toHaveLength(2);
    expect(received).toHaveLength(1);
  });

  it('a claim left by a crashed worker is recovered after it lapses', async () => {
    reply(500, {});
    const email = await registerUser();
    const row = await rowFor(email, 'verify_email');
    await ctx.owner.notification.update({ where: { id: row.id }, data: { status: 'sending', lockedUntil: new Date(Date.now() - 1000) } });
    expect(await mail.runDelivery(new Date())).toMatchObject({ attempted: 1, sent: 1 });
  });

  it('the application role cannot delete delivery history; a "sent" row needs the provider id', async () => {
    const email = await registerUser();
    const row = await rowFor(email, 'verify_email');
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM notifications WHERE id = '${row.id}'`)).rejects.toThrow(/permission denied/);
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE notifications SET status = 'queued', payload_enc = NULL, provider_message_id = NULL, sent_at = NULL WHERE id = '${row.id}'`)).resolves.toBe(1);
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE notifications SET status = 'sent', sent_at = now() WHERE id = '${row.id}'`)).rejects.toThrow(/notifications_sent_has_provider/);
  });
});

describe('Health endpoints', () => {
  it('liveness answers; readiness checks the database and reveals no hosts or keys', async () => {
    expect((await api(ctx).get('/api/v1/health')).body).toEqual({ status: 'ok' });
    const r = await api(ctx).get('/api/v1/health/ready');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ready', app_env: 'test', checks: { database: 'ok', mail_mode: 'resend' } });
    expect(JSON.stringify(r.body)).not.toMatch(/re_|postgres|127\.0\.0\.1/);
  });
});

describe('Mail configuration and templates', () => {
  const base = { ...testEnv() };
  it('MAIL_MODE=smtp is refused (it never had a transport); resend needs a key and a real sender domain', () => {
    expect(() => loadConfig({ ...base, MAIL_MODE: 'smtp' } as never)).toThrow(/MAIL_MODE must be capture or resend/);
    expect(() => loadConfig({ ...base, MAIL_MODE: 'resend', RESEND_API_KEY: '', MAIL_FROM: FROM } as never)).toThrow(/requires RESEND_API_KEY/);
    expect(() => loadConfig({ ...base, MAIL_MODE: 'resend', RESEND_API_KEY: KEY, MAIL_FROM: 'no-reply@ucoex.local' } as never)).toThrow(/verified in Resend/);
    expect(() => loadConfig({ ...base, APP_ENV: 'local', MAIL_MODE: 'resend', RESEND_API_KEY: KEY, MAIL_FROM: FROM,
      RESEND_API_URL: 'http://api.resend.com' } as never)).toThrow(/must use https/);
    expect(loadConfig({ ...base, MAIL_MODE: 'resend', RESEND_API_KEY: KEY, MAIL_FROM: FROM, RESEND_API_URL: 'https://api.resend.com' } as never).MAIL_MODE).toBe('resend');
  });

  it('templates escape every value, keep tokens out of the subject and refuse unknown templates or missing data', () => {
    const m = renderMail('org_rejected', { note: '<script>alert(1)</script>', org_id: 'x' }, 'https://app.example.in');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
    const v = renderMail('verify_email', { token: 'tok_SECRET' }, 'https://app.example.in');
    expect(v.subject).not.toContain('tok_SECRET');
    expect(v.text).toContain('https://app.example.in/verify-email?token=tok_SECRET');
    // Branding: product name in the subject and header; COSMY Group named as the operator; no legacy product names.
    for (const t of ['verify_email', 'org_verified', 'password_changed']) {
      const r = renderMail(t, { token: 't', org_id: 'x' }, 'https://app.example.in');
      expect(r.subject).toMatch(/\| Bharat UCO Exchange$/);
      expect(r.text).toContain('Bharat UCO Exchange is operated by COSMY Group.');
      expect(`${r.subject}${r.html}${r.text}`).not.toMatch(/UCOEX|COSMY UCO Exchange|COSMY(?! Group)/);
    }
    expect(() => renderMail('no_such_template', {}, 'https://x.in')).toThrow(/not defined/);
    expect(() => renderMail('password_reset', {}, 'https://x.in')).toThrow(/missing data.token/);
  });
});
