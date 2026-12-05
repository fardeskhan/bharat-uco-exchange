import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOBILE_TAKEN_MESSAGE } from '../src/modules/identity/auth.service';
import { http, ip, PASSWORD, startApp, TestCtx, uniqueEmail } from './helpers';

// Registration conflicts. Mobile: a clear 409 MOBILE_ALREADY_EXISTS. Email: deliberately NOT revealed (F-01, SPEC-12): a
// duplicate email gets the same generic 201 as a new one and the existing owner is told, also when two registrations race.

const GENERIC = { message: 'If this email can be used, we have sent a verification link to it.' };
const syntheticMobile = () => `+919${crypto.randomInt(100_000_000, 999_999_999)}`;

describe('Registration conflicts (§13.2 POST /auth/register)', () => {
  let ctx: TestCtx;
  beforeAll(async () => { ctx = await startApp(); });
  afterAll(async () => { await ctx.close(); });

  const reg = (email: string, mobile?: string) => http(ctx).post('/api/v1/auth/register').set('x-test-client-ip', ip())
    .send({ email, password: PASSWORD, name: 'Synthetic Tester', ...(mobile ? { mobile } : {}),
      consents: [{ purpose: 'platform_terms', notice_version: 'test-1' }] });
  const users = (where: object) => ctx.owner.user.count({ where });

  it('a mobile number already registered → 409 MOBILE_ALREADY_EXISTS with a clear message and no internals', async () => {
    const mobile = syntheticMobile();
    expect((await reg(uniqueEmail('mob-first'), mobile)).status).toBe(201);
    const second = uniqueEmail('mob-second');
    const r = await reg(second, mobile);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('MOBILE_ALREADY_EXISTS');
    expect(r.body.error.message).toBe(MOBILE_TAKEN_MESSAGE);
    expect(JSON.stringify(r.body)).not.toMatch(/P2002|prisma|mobile_e164|users_|constraint|unique|SQL|stack|\bat\s/i);
    // Nothing was created for the rejected registration: no user, no verification e-mail, no orphan token.
    expect(await users({ email: second })).toBe(0);
    expect(ctx.mail.lastTo(second, 'verify_email')).toBeUndefined();
  });

  it('an email already registered → the generic 201 (no enumeration) and the owner gets "account exists"', async () => {
    const email = uniqueEmail('dup-email');
    const first = await reg(email);
    const second = await reg(email, syntheticMobile());
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual(GENERIC);
    expect(ctx.mail.lastTo(email, 'account_exists')).toBeDefined();
    expect(await users({ email })).toBe(1);
  });

  it('two simultaneous registrations of the same email: both get the generic 201, exactly one account, no 500', async () => {
    const email = uniqueEmail('race-email');
    const results = await Promise.all([reg(email), reg(email), reg(email)]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    for (const r of results) expect(r.body).toEqual(GENERIC);
    expect(await users({ email })).toBe(1);
  });

  it('two simultaneous registrations with the same mobile: one account, the other 409 MOBILE_ALREADY_EXISTS', async () => {
    const mobile = syntheticMobile();
    const [a, b] = [uniqueEmail('race-mob-a'), uniqueEmail('race-mob-b')];
    const results = await Promise.all([reg(a, mobile), reg(b, mobile)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.body.error.code).toBe('MOBILE_ALREADY_EXISTS');
    expect(await users({ mobileE164: mobile })).toBe(1);
    expect(await users({ email: { in: [a, b] } })).toBe(1);
  });

  it('registration without a mobile number is unaffected', async () => {
    const email = uniqueEmail('no-mobile');
    const r = await reg(email);
    expect(r.status).toBe(201);
    expect(ctx.mail.lastTo(email, 'verify_email')).toBeDefined();
  });
});
