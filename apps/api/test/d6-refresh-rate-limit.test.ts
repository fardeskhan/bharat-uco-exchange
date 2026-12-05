import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieValue, http, ip, login, newUser, PASSWORD, Session, startApp, TestCtx, uniqueEmail } from './helpers';

// D6 (approved 5 Dec 2026): session renewal has its own rate limits, separate from sign-in.
//   sign-in, registration, password reset, MFA: RATE_LIMIT_AUTH_PER_MIN (10/min per IP), unchanged
//   POST /auth/refresh: RATE_LIMIT_REFRESH_PER_MIN (30/min per IP) and RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN (10/min per session family)
// Every limit answers 429 RATE_LIMITED with Retry-After. Rotation, reuse detection and expiry are unchanged (auth.test S-11).

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10', RATE_LIMIT_REFRESH_PER_MIN: '30', RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN: '10' });
});
afterAll(async () => { await ctx?.close(); });

/** The limiter uses fixed one-minute windows: start each test well inside one, so all its requests share it. */
async function clearOfWindowBoundary(needMs = 20_000): Promise<void> {
  const toBoundary = 60_000 - (Date.now() % 60_000);
  if (toBoundary < needMs) await new Promise((r) => setTimeout(r, toBoundary + 100));
}

/** One renewal as the browser sends it: refresh cookie + double-submit CSRF. Returns the response and the rotated cookies. */
async function renew(s: { rt: string; csrf: string }, fromIp = ip()) {
  const r = await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', fromIp)
    .set('Cookie', [`ucoex_rt=${s.rt}`, `ucoex_csrf=${s.csrf}`]).set('X-CSRF-Token', s.csrf);
  const cookies = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
  return { r, next: r.status === 200 ? { rt: cookieValue(cookies, 'ucoex_rt')!, csrf: cookieValue(cookies, 'ucoex_csrf')! } : s };
}
const cookiesOf = (s: Session) => ({ rt: cookieValue(s.cookies, 'ucoex_rt')!, csrf: s.csrf });

function expectRateLimited(r: { status: number; body: { error?: { code: string } }; headers: Record<string, string> }) {
  expect(r.status).toBe(429);
  expect(r.body.error?.code).toBe('RATE_LIMITED');
  const retry = Number(r.headers['retry-after']);
  expect(Number.isInteger(retry) && retry >= 1 && retry <= 60).toBe(true);
}

describe('D6: session renewal has its own rate limits', () => {
  it('1. renewal and sign-in use independent per-IP buckets', async () => {
    await clearOfWindowBoundary();
    const office = ip();
    const s = await newUser(ctx, 'd6a');
    // Use up the sign-in bucket for this IP: 10 failed logins, the 11th is limited.
    for (let i = 0; i < 10; i++) {
      const r = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', office).send({ email: uniqueEmail('nobody'), password: 'whatever-123456' });
      expect(r.status).toBe(401);
    }
    expectRateLimited(await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', office).send({ email: s.email, password: PASSWORD }) as never);
    // Renewal from the same IP still works.
    expect((await renew(cookiesOf(s), office)).r.status).toBe(200);

    // And the other way round: use up the renewal bucket of a second IP (30 renewals; no cookie, so each is a 401)...
    const office2 = ip();
    for (let i = 0; i < 30; i++) expect((await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', office2)).status).toBe(401);
    expectRateLimited(await http(ctx).post('/api/v1/auth/refresh').set('x-test-client-ip', office2) as never);
    // ...and sign-in from that IP is unaffected.
    const ok = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', office2).send({ email: s.email, password: PASSWORD });
    expect(ok.status).toBe(200);
  });

  it('2. several tabs of one browser renew in turn (as the web client does under its Web Lock); concurrent use of one token is still single-use', async () => {
    await clearOfWindowBoundary();
    const s = await newUser(ctx, 'd6tabs');
    // Three tabs, three page loads each = 9 renewals in a minute, each presenting the latest cookie: all succeed.
    let jar = cookiesOf(s);
    for (let i = 0; i < 9; i++) {
      const { r, next } = await renew(jar);
      expect(r.status).toBe(200);
      jar = next;
    }
    // Two requests racing with the same token: never both succeed, and neither is rate-limited (10th renewal of the family).
    const s2 = await newUser(ctx, 'd6race');
    const same = cookiesOf(s2);
    const statuses = (await Promise.all([renew(same), renew(same)])).map((x) => x.r.status).sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(401);
  });

  it('3. many sessions behind one shared IP can all renew (more than the 10/min sign-in limit)', async () => {
    const users = await Promise.all(Array.from({ length: 12 }, (_, i) => newUser(ctx, `d6ip${i}`)));
    await clearOfWindowBoundary();
    const office = ip();
    for (const u of users) expect((await renew(cookiesOf(u), office)).r.status).toBe(200);
  });

  it('4. the per-session limit stops the 11th renewal of one session in a minute, with Retry-After, and leaves the session usable', async () => {
    await clearOfWindowBoundary();
    const s = await newUser(ctx, 'd6sess');
    let jar = cookiesOf(s);
    for (let i = 0; i < 10; i++) {
      const { r, next } = await renew(jar); // a fresh IP each time: only the session limit applies
      expect(r.status).toBe(200);
      jar = next;
    }
    const limited = await renew(jar);
    expectRateLimited(limited.r as never);
    // The refused renewal did not rotate or revoke anything: exactly one live session row, the one the browser still holds.
    expect(await ctx.owner.userSession.count({ where: { userId: s.userId, revokedAt: null } })).toBe(1);
    expect(await ctx.owner.auditLog.count({ where: { action: 'session.reuse_detected', actorUserId: s.userId } })).toBe(0);
    // Other sessions of the same user are counted separately.
    const other = await login(ctx, s.email);
    expect((await renew(cookiesOf(other))).r.status).toBe(200);
  });

  it('5. sign-in endpoints still stop at 10/min per IP (login, registration, password reset share the bucket); renewals do not count towards it', async () => {
    await clearOfWindowBoundary();
    const office = ip();
    const s = await newUser(ctx, 'd6auth');
    // 25 renewals from this IP first (inside the 30/min renewal limit, one session each round of 9 to stay inside 10/session).
    let jar = cookiesOf(s);
    for (let i = 0; i < 25; i++) {
      if (i % 9 === 0 && i > 0) jar = cookiesOf(await login(ctx, s.email));
      const { r, next } = await renew(jar, office);
      expect(r.status).toBe(200);
      jar = next;
    }
    // Then 10 sign-in requests of mixed kinds from the same IP: none limited...
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', office).send({ email: uniqueEmail('nobody'), password: 'whatever-123456' })).status);
    for (let i = 0; i < 3; i++) statuses.push((await http(ctx).post('/api/v1/auth/password/forgot').set('x-test-client-ip', office).send({ email: uniqueEmail('nobody') })).status);
    for (let i = 0; i < 3; i++) statuses.push((await http(ctx).post('/api/v1/auth/register').set('x-test-client-ip', office)
      .send({ email: uniqueEmail('d6reg'), password: PASSWORD, name: 'Synthetic Tester', consents: [{ purpose: 'platform_terms', notice_version: 'test-1' }] })).status);
    expect(statuses).not.toContain(429);
    // ...and the 11th is.
    expectRateLimited(await http(ctx).post('/api/v1/auth/mfa/verify').set('x-test-client-ip', office).send({ challenge_id: 'x'.repeat(20), code: '123456' }) as never);
  });
});

