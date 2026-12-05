import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieValue, http, ip, login, PASSWORD, register, startApp, TestCtx, uniqueEmail } from './helpers';

let ctx: TestCtx;
beforeAll(async () => { ctx = await startApp(); });
afterAll(async () => { await ctx.close(); });

describe('Forced password change for an account provisioned with an initial password (§16.5)', () => {
  it('only securing routes work until the password is changed; the change re-checks the old one, revokes other sessions and is audited', async () => {
    const email = await register(ctx, uniqueEmail('forced'));
    const other = await login(ctx, email); // a second device, signed in before the change
    const s = await login(ctx, email);
    const user = await ctx.owner.user.update({ where: { email }, data: { passwordChangeRequired: true } });
    const get = (p: string, t = s.token) => http(ctx).get(`/api/v1${p}`).set({ Authorization: `Bearer ${t}` });
    const post = (p: string, body: object, t = s.token) => http(ctx).post(`/api/v1${p}`).set({ Authorization: `Bearer ${t}` }).set('x-test-client-ip', ip()).send(body);
    expect((await get('/me')).body.password_change_required).toBe(true);
    expect((await get('/me/sessions')).status).toBe(200);
    const blocked = await get('/academy/enrollments');
    expect([blocked.status, blocked.body.error.code]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    expect((await post('/auth/password/change', { current_password: 'not-the-password-1', new_password: 'a-brand-new-pass-77' })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await post('/auth/password/change', { current_password: PASSWORD, new_password: PASSWORD })).status).toBe(400);
    expect((await post('/auth/password/change', { current_password: PASSWORD, new_password: 'short' })).status).toBe(400);
    const ok = await post('/auth/password/change', { current_password: PASSWORD, new_password: 'a-brand-new-pass-77' });
    expect([ok.status, ok.body.changed]).toEqual([200, true]);
    expect((await get('/me')).body.password_change_required).toBe(false);
    expect((await get('/academy/enrollments')).status).toBe(200); // this session continues
    expect((await get('/me', other.token)).status).toBe(401); // the other device is signed out
    await expect(login(ctx, email)).rejects.toThrow(/login failed 401/);
    expect((await login(ctx, email, 'a-brand-new-pass-77')).token).toBeTruthy();
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.password_changed', resourceId: user.id } })).toBe(1);
    expect(ctx.mail.lastTo(email, 'password_changed')).toBeDefined();
  });
});

describe('Phase 8: the settings page signs out one other device', () => {
  it('DELETE /me/sessions/:familyId revokes only that session family, is audited, and cannot touch another user\'s session', async () => {
    const email = await register(ctx, uniqueEmail('sessrev'));
    const phone = await login(ctx, email);
    const laptop = await login(ctx, email);
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
    const list = (await http(ctx).get('/api/v1/me/sessions').set(auth(laptop.token))).body as { id: string }[];
    expect(list.length).toBeGreaterThanOrEqual(2);
    const phoneFamily = (await ctx.owner.userSession.findMany({ where: { user: { email } }, orderBy: { createdAt: 'asc' } }))[0]!.familyId;
    expect(list.map((s) => s.id)).toContain(phoneFamily);
    const other = await login(ctx, await register(ctx, uniqueEmail('sessoth')));
    expect((await http(ctx).delete(`/api/v1/me/sessions/${phoneFamily}`).set(auth(other.token))).status).toBe(404);
    const r = await http(ctx).delete(`/api/v1/me/sessions/${phoneFamily}`).set(auth(laptop.token));
    expect([r.status, r.body.status]).toEqual([200, 'revoked']);
    expect((await http(ctx).get('/api/v1/me').set(auth(phone.token))).status).toBe(401);
    expect((await http(ctx).get('/api/v1/me').set(auth(laptop.token))).status).toBe(200);
    expect((await http(ctx).delete(`/api/v1/me/sessions/${phoneFamily}`).set(auth(laptop.token))).status).toBe(404); // already revoked
    expect(await ctx.owner.auditLog.count({ where: { action: 'session.revoked', resourceId: phoneFamily } })).toBe(1);
  });

  it('GET /auth/health answers without a session', async () => {
    expect((await http(ctx).get('/api/v1/auth/health')).body).toEqual({ status: 'ok' });
  });
});

describe('Authentication (v3.2 §11.1, §13.2, §16.5)', () => {
  it('F-01: registering an existing email gives the same generic response, no second account, email to the owner', async () => {
    const email = await register(ctx);
    const res = await http(ctx).post('/api/v1/auth/register').set('x-test-client-ip', ip())
      .send({ email, password: 'another-password-123', name: 'Second Attempt' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ message: expect.any(String) });
    expect(await ctx.owner.user.count({ where: { email } })).toBe(1);
    expect(ctx.mail.lastTo(email, 'account_exists')).toBeDefined();
  });

  it('email verification: unverified accounts may read /me but cannot create an organization', async () => {
    const email = await register(ctx, uniqueEmail(), false);
    const s = await login(ctx, email);
    expect((await http(ctx).get('/api/v1/me').set('Authorization', `Bearer ${s.token}`)).body.status).toBe('pending_verification');
    const res = await http(ctx).post('/api/v1/orgs').set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', 'k-unverified-0001').send({ org_type: 'generator', legal_name: 'Should Fail' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    // Verify: single-use token
    const token = ctx.mail.lastTo(email, 'verify_email')!.data.token;
    expect((await http(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token })).status).toBe(200);
    expect((await http(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token })).status).toBe(400);
    const audit = await ctx.owner.auditLog.findFirst({ where: { action: 'user.email_verified', resourceId: s.userId } });
    expect(audit).not.toBeNull();
  });

  it('lockout after 5 failed attempts (§11.1 active → locked), with an email alert and audit', async () => {
    const email = await register(ctx);
    for (let i = 0; i < 5; i++) {
      const r = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email, password: 'wrong-password-xx' });
      expect(r.status).toBe(401);
    }
    const locked = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email, password: PASSWORD });
    expect(locked.status).toBe(403);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email } });
    expect(user.status).toBe('locked');
    expect(ctx.mail.lastTo(email, 'account_locked')).toBeDefined();
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.locked', resourceId: user.id } })).toBe(1);

    // Backoff expires → next correct login unlocks (§11.1 locked → active)
    await ctx.owner.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    await login(ctx, email);
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe('active');
  });

  it('S-12: auth endpoints are rate-limited per IP (10/min) → 429', async () => {
    const fixedIp = ip();
    const statuses: number[] = [];
    // The limiter uses fixed one-minute windows; start clear of a window boundary so the 12 requests share one window
    // (otherwise the count legitimately restarts mid-test, which made this test flaky in CI). The limiter is unchanged.
    const toBoundary = 60_000 - (Date.now() % 60_000);
    if (toBoundary < 10_000) await new Promise((r) => setTimeout(r, toBoundary + 100));
    for (let i = 0; i < 12; i++) {
      const r = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', fixedIp)
        .send({ email: uniqueEmail('nobody'), password: 'whatever-123456' });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('S-11: refresh rotates the token; reusing a rotated token revokes the whole family', async () => {
    const s = await login(ctx, await register(ctx));
    const rt1 = cookieValue(s.cookies, 'ucoex_rt')!;
    const r1 = await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', ip())
      .set('Cookie', [`ucoex_rt=${rt1}`, `ucoex_csrf=${s.csrf}`]).set('X-CSRF-Token', s.csrf);
    expect(r1.status).toBe(200);
    const cookies2 = ([] as string[]).concat(r1.headers['set-cookie']);
    const rt2 = cookieValue(cookies2, 'ucoex_rt')!;
    const csrf2 = cookieValue(cookies2, 'ucoex_csrf')!;
    expect(rt2).not.toBe(rt1);

    // Reuse the old one → family revoked
    const reuse = await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', ip())
      .set('Cookie', [`ucoex_rt=${rt1}`, `ucoex_csrf=${s.csrf}`]).set('X-CSRF-Token', s.csrf);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('SESSION_REVOKED');
    // The newer token is dead too, and so is the newer access token
    const after = await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', ip())
      .set('Cookie', [`ucoex_rt=${rt2}`, `ucoex_csrf=${csrf2}`]).set('X-CSRF-Token', csrf2);
    expect(after.status).toBe(401);
    expect((await http(ctx).get('/api/v1/me').set('Authorization', `Bearer ${r1.body.access_token}`)).status).toBe(401);
    // Two detections: rt1 (the rotated token) and then rt2 (revoked by the family revocation) were both presented.
    expect(await ctx.owner.auditLog.count({ where: { action: 'session.reuse_detected', actorUserId: s.userId } })).toBe(2);
  });

  it('refresh requires the CSRF token (double-submit)', async () => {
    const s = await login(ctx, await register(ctx));
    const r = await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', ip())
      .set('Cookie', [`ucoex_rt=${cookieValue(s.cookies, 'ucoex_rt')}`, `ucoex_csrf=${s.csrf}`]);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_FAILED');
  });

  it('refresh cookie is HttpOnly, SameSite=Strict and scoped to the auth path', async () => {
    const s = await login(ctx, await register(ctx));
    const rt = s.cookies.find((c) => c.startsWith('ucoex_rt='))!;
    expect(rt).toMatch(/HttpOnly/i);
    expect(rt).toMatch(/SameSite=Strict/i);
    expect(rt).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('logout revokes the session; the access token stops working', async () => {
    const s = await login(ctx, await register(ctx));
    expect((await http(ctx).post('/api/v1/auth/logout').set('Authorization', `Bearer ${s.token}`)).status).toBe(200);
    expect((await http(ctx).get('/api/v1/me').set('Authorization', `Bearer ${s.token}`)).status).toBe(401);
  });

  it('password reset: generic response, single-use token, revokes all sessions', async () => {
    const email = await register(ctx);
    const s = await login(ctx, email);
    const unknown = await http(ctx).post('/api/v1/auth/password/forgot').set('x-test-client-ip', ip()).send({ email: uniqueEmail() });
    const known = await http(ctx).post('/api/v1/auth/password/forgot').set('x-test-client-ip', ip()).send({ email });
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    const token = ctx.mail.lastTo(email, 'password_reset')!.data.token;
    const newPassword = 'brand-new-password-42';
    expect((await http(ctx).post('/api/v1/auth/password/reset').set('x-test-client-ip', ip()).send({ token, password: newPassword })).status).toBe(200);
    expect((await http(ctx).get('/api/v1/me').set('Authorization', `Bearer ${s.token}`)).status).toBe(401);
    expect((await http(ctx).post('/api/v1/auth/password/reset').set('x-test-client-ip', ip()).send({ token, password: newPassword })).status).toBe(400);
    await login(ctx, email, newPassword);
  });

  it('passwords are stored as argon2id hashes, never in the audit log', async () => {
    const email = await register(ctx);
    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    const logs = await ctx.owner.auditLog.findMany({ where: { resourceId: user.id } });
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
    expect(JSON.stringify(logs)).not.toContain(user.passwordHash);
  });
});
