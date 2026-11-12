import { authenticator } from 'otplib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, grantStaffRole, http, ip, newStaff, newUser, PASSWORD, Session, startApp, TestCtx } from './helpers';

// IMPL-27 (TOTP replay) and IMPL-28 (recovery codes, staff 2FA reset). These tests deliberately do NOT use the
// totpCode() fixture: they run against the real clock and the real last-used-step rule. Synthetic users only.
let ctx: TestCtx;
const API = '/api/v1/auth';

/** The code an authenticator shows `offsetSteps` time-steps from now (the server accepts ±1 step). */
function codeAt(secret: string, offsetSteps: number): string {
  return authenticator.clone({ epoch: Date.now() + offsetSteps * 30_000 }).generate(secret);
}

/** A staff member enrolled through the API: returns the secret, the enrolment code and the recovery codes. */
async function enrolledStaff(role = 'compliance') {
  const s = await newUser(ctx, 'mfah');
  await grantStaffRole(ctx, s.userId, role);
  const setup = await http(ctx).post(`${API}/mfa/setup`).set(bearer(s));
  const enrolCode = authenticator.generate(setup.body.secret);
  const en = await http(ctx).post(`${API}/mfa/enable`).set(bearer(s)).send({ code: enrolCode });
  expect(en.status).toBe(200);
  return { s, secret: setup.body.secret as string, enrolCode, recovery: en.body.recovery_codes as string[] };
}

async function challenge(s: Session) {
  const r = await http(ctx).post(`${API}/login`).set('x-test-client-ip', ip()).send({ email: s.email, password: PASSWORD });
  expect(r.body.mfa_required).toBe(true);
  return r.body.challenge_id as string;
}
const verify = (challenge_id: string, body: Record<string, string>) =>
  http(ctx).post(`${API}/mfa/verify`).set('x-test-client-ip', ip()).send({ challenge_id, ...body });

beforeAll(async () => { ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000' }); });
afterAll(async () => { await ctx.close(); });

describe('IMPL-27: a TOTP time-step authenticates only once', () => {
  it('the enrolment code cannot then sign in (the UAT-14 case); a newer step can, once', async () => {
    const { s, secret, enrolCode } = await enrolledStaff();
    const replay = await verify(await challenge(s), { code: enrolCode });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('INVALID_MFA_CODE');
    const next = codeAt(secret, 1);
    expect((await verify(await challenge(s), { code: next })).status).toBe(200);
    expect((await verify(await challenge(s), { code: next })).status).toBe(401); // same step again
    // An older step inside the ±1 window is refused once a newer one has authenticated.
    expect((await verify(await challenge(s), { code: codeAt(secret, 0) })).status).toBe(401);
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.mfa_failed', resourceId: s.userId } })).toBe(3);
  });

  it('two simultaneous sign-ins with the same code: exactly one succeeds', async () => {
    const { s, secret } = await enrolledStaff();
    const [c1, c2] = [await challenge(s), await challenge(s)];
    const code = codeAt(secret, 1);
    const res = await Promise.all([verify(c1, { code }), verify(c2, { code })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('step-up re-authentication refuses a code already used to sign in; a wrong password does not burn a code', async () => {
    const sa1 = await newStaff(ctx, ['super_admin'], 'mfah-sa1');
    const { s: target, secret } = await enrolledStaff('support');
    const sa2 = await enrolledStaff('super_admin');
    const code = codeAt(sa2.secret, 1);
    const signedIn = await verify(await challenge(sa2.s), { code });
    expect(signedIn.status).toBe(200);
    const sa2Token = { Authorization: `Bearer ${signedIn.body.access_token}` };
    const p = await http(ctx).post(`/api/v1/admin/staff/${target.userId}/reset-mfa`).set(bearer(sa1)).send({ reason: 'IMPL-27 replay test' });
    expect(p.status).toBe(202);
    const reused = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(sa2Token).send({ password: PASSWORD, totp_code: code });
    expect(reused.status).toBe(401);
    expect(reused.body.error.code).toBe('REAUTH_FAILED');
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { id: target.userId } })).totpEnabledAt).not.toBeNull(); // nothing executed
    // No newer step exists inside the window yet, so open one (fixture), then: wrong password + that code → refused,
    // and the same code still works with the right password (the wrong password did not consume it).
    await ctx.owner.user.update({ where: { id: sa2.s.userId }, data: { totpLastStep: null } });
    const unused = codeAt(sa2.secret, 0);
    const wrongPw = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(sa2Token)
      .send({ password: 'wrong-password-123', totp_code: unused });
    expect(wrongPw.status).toBe(401);
    const right = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(sa2Token).send({ password: PASSWORD, totp_code: unused });
    expect(right.status).toBe(200);
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { id: target.userId } })).totpEnabledAt).toBeNull();
    void secret;
  });
});

describe('IMPL-27: invalid input, window, isolation and failure paths', () => {
  it('malformed codes are refused by validation; wrong and out-of-window codes are refused and consume nothing', async () => {
    const { s, secret } = await enrolledStaff();
    const c = await challenge(s);
    expect((await verify(c, { code: '12345' })).status).toBe(400); // malformed
    expect((await verify(c, { code: 'abcdef' })).status).toBe(400);
    const valid = codeAt(secret, 1);
    const wrong = valid === '000000' ? '111111' : '000000';
    expect((await verify(c, { code: wrong })).status).toBe(401);
    expect((await verify(c, { code: codeAt(secret, 4) })).status).toBe(401); // +2 min: outside the ±1-step window
    expect((await verify(c, { code: codeAt(secret, -4) })).status).toBe(401); // -2 min
    // None of the failures above consumed anything: the valid newer-step code still works.
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { id: s.userId } })).totpLastStep).not.toBeNull(); // only enrolment's step
    expect((await verify(c, { code: valid })).status).toBe(200);
  });

  it('replay state is per user: two staff members using codes of the same time-step do not interfere', async () => {
    const a = await enrolledStaff();
    const b = await enrolledStaff();
    const [ca, cb] = [await challenge(a.s), await challenge(b.s)];
    const res = await Promise.all([verify(ca, { code: codeAt(a.secret, 1) }), verify(cb, { code: codeAt(b.secret, 1) })]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    const [ua, ub] = await Promise.all([a.s.userId, b.s.userId].map((id) => ctx.owner.user.findUniqueOrThrow({ where: { id } })));
    expect(ua.totpLastStep).toBe(ub.totpLastStep); // same step consumed independently by each user
  });

  it('enrolment refuses a wrong code and stays disabled; responses never reveal the secret or the last step', async () => {
    const s = await newUser(ctx, 'mfah-en');
    await grantStaffRole(ctx, s.userId, 'support');
    const setup = await http(ctx).post(`${API}/mfa/setup`).set(bearer(s));
    const valid = authenticator.generate(setup.body.secret);
    const bad = await http(ctx).post(`${API}/mfa/enable`).set(bearer(s)).send({ code: valid === '000000' ? '111111' : '000000' });
    expect(bad.status).toBe(400);
    expect((await ctx.owner.user.findUniqueOrThrow({ where: { id: s.userId } })).totpEnabledAt).toBeNull();
    const ok = await http(ctx).post(`${API}/mfa/enable`).set(bearer(s)).send({ code: valid });
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.body).sort()).toEqual(['recovery_codes', 'status']);
    const me = await http(ctx).get('/api/v1/me').set(bearer(s));
    expect(JSON.stringify(me.body)).not.toMatch(/totp_last_step|totpLastStep|totp_secret|recovery/i);
  });

  it('exceptional path: a step-up code consumed for an approval that then fails stays consumed (fail-safe)', async () => {
    const sa1 = await newStaff(ctx, ['super_admin'], 'mfah-x1');
    const sa2 = await enrolledStaff('super_admin');
    const target = await enrolledStaff('support');
    const p = await http(ctx).post(`/api/v1/admin/staff/${target.s.userId}/reset-mfa`).set(bearer(sa1)).send({ reason: 'exceptional path test' });
    // The target changes after the proposal (factor already reset elsewhere) → approval goes stale.
    await ctx.owner.user.update({ where: { id: target.s.userId }, data: { totpEnabledAt: null } });
    const signedIn = await verify(await challenge(sa2.s), { code: codeAt(sa2.secret, 1) }); // enrolment consumed the current step
    expect(signedIn.status).toBe(200);
    const h = { Authorization: `Bearer ${signedIn.body.access_token}` };
    await ctx.owner.user.update({ where: { id: sa2.s.userId }, data: { totpLastStep: null } }); // open one step for the approval
    const code = codeAt(sa2.secret, 0);
    const stale = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(h).send({ password: PASSWORD, totp_code: code });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_ACTION');
    const p2 = await http(ctx).post(`/api/v1/admin/staff/${(await enrolledStaff('support')).s.userId}/reset-mfa`).set(bearer(sa1))
      .send({ reason: 'second action for replay check' });
    const replay = await http(ctx).post(`/api/v1/admin/actions/${p2.body.id}/approve`).set(h).send({ password: PASSWORD, totp_code: code });
    expect(replay.status).toBe(401);
  });
});

describe('IMPL-28: recovery codes', () => {
  it('enrolment returns 10 distinct codes once; only HMACs are stored', async () => {
    const { s, recovery } = await enrolledStaff();
    expect(recovery).toHaveLength(10);
    expect(new Set(recovery).size).toBe(10);
    for (const c of recovery) expect(c).toMatch(/^[A-HJKMNP-TV-Z2-9]{5}-[A-HJKMNP-TV-Z2-9]{5}$/);
    const rows = await ctx.owner.userRecoveryCode.findMany({ where: { userId: s.userId } });
    expect(rows).toHaveLength(10);
    for (const r of rows) {
      expect(r.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(recovery.some((c) => r.codeHash.includes(c.replace('-', '')))).toBe(false);
    }
  });

  it('a recovery code signs in once, is audited and alerts the user; it cannot be reused or restored', async () => {
    const { s, recovery } = await enrolledStaff();
    const ok = await verify(await challenge(s), { recovery_code: recovery[0].toLowerCase() }); // case/format tolerant
    expect(ok.status).toBe(200);
    expect((await http(ctx).get('/api/v1/admin/me').set({ Authorization: `Bearer ${ok.body.access_token}` })).status).toBe(200);
    const audit = await ctx.owner.auditLog.findFirst({ where: { action: 'user.mfa_recovery_code_used', resourceId: s.userId } });
    expect(audit?.after).toMatchObject({ remaining: 9 });
    expect(ctx.mail.lastTo(s.email, 'mfa_recovery_code_used')?.data.remaining).toBe('9');
    expect((await verify(await challenge(s), { recovery_code: recovery[0] })).status).toBe(401);
    expect((await verify(await challenge(s), { recovery_code: 'AAAAA-AAAAA' })).status).toBe(401);
    expect((await verify(await challenge(s), { code: '123456', recovery_code: recovery[1] })).status).toBe(400); // one factor only
    const used = await ctx.owner.userRecoveryCode.findFirstOrThrow({ where: { userId: s.userId, usedAt: { not: null } } });
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE user_recovery_codes SET used_at = NULL WHERE id = '${used.id}'`)).rejects.toThrow(/WRITE_ONCE/);
    // C1: least privilege — refused by grants before the trigger is even reached.
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM user_recovery_codes WHERE id = '${used.id}'`)).rejects.toThrow(/permission denied/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE user_recovery_codes SET code_hash = 'x' WHERE id = '${used.id}'`)).rejects.toThrow(/permission denied/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE user_recovery_codes SET user_id = user_id WHERE id = '${used.id}'`)).rejects.toThrow(/permission denied/);
    // C3: the alert email is count-only — its data carries exactly one field, the number of unused codes left.
    const alert = ctx.mail.lastTo(s.email, 'mfa_recovery_code_used')!;
    expect(Object.keys(alert.data)).toEqual(['remaining']);
    expect(alert.data.remaining).toMatch(/^\d+$/);
  });

  it('generation is unpredictable: 600 codes are unique and symbols are close to uniform (CSPRNG)', async () => {
    const { s } = await enrolledStaff();
    const mfa = ctx.app.get((await import('../src/modules/identity/mfa.service')).MfaService);
    const all: string[] = [];
    for (let i = 0; i < 60; i++) all.push(...(await ctx.owner.$transaction((tx) => mfa.issueRecoveryCodes(tx as never, s.userId))));
    expect(new Set(all).size).toBe(600);
    const counts = new Map<string, number>();
    for (const ch of all.join('').replace(/-/g, '')) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect(counts.size).toBe(30); // every symbol of the 30-symbol alphabet appears
    const expected = 6000 / 30;
    const chi2 = [...counts.values()].reduce((acc, n) => acc + (n - expected) ** 2 / expected, 0);
    expect(chi2).toBeLessThan(70); // df = 29; p ≈ 0.00003 — fails only for a clearly non-uniform generator
    // Successive sets share nothing (no counter or timestamp structure).
    expect(all.slice(0, 10).some((c) => all.slice(10, 20).includes(c))).toBe(false);
  });

  it('two simultaneous sign-ins with the same recovery code: exactly one succeeds', async () => {
    const { s, recovery } = await enrolledStaff();
    const [c1, c2] = [await challenge(s), await challenge(s)];
    const res = await Promise.all([verify(c1, { recovery_code: recovery[3] }), verify(c2, { recovery_code: recovery[3] })]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await ctx.owner.userRecoveryCode.count({ where: { userId: s.userId, usedAt: { not: null } } })).toBe(1);
  });

  it("a recovery code works only for its own user, and plaintext codes appear in no response, audit row or email", async () => {
    const a = await enrolledStaff();
    const b = await enrolledStaff();
    expect((await verify(await challenge(b.s), { recovery_code: a.recovery[0] })).status).toBe(401);
    expect(await ctx.owner.userRecoveryCode.count({ where: { userId: a.s.userId, usedAt: { not: null } } })).toBe(0);
    const ok = await verify(await challenge(a.s), { recovery_code: a.recovery[0] });
    expect(JSON.stringify(ok.body)).not.toContain(a.recovery[0]);
    const audits = await ctx.owner.auditLog.findMany({ where: { resourceId: { in: [a.s.userId, b.s.userId] } } });
    const auditText = JSON.stringify(audits);
    for (const c of [...a.recovery, ...b.recovery]) {
      expect(auditText).not.toContain(c);
      expect(auditText).not.toContain(c.replace('-', ''));
    }
    const mails = JSON.stringify(ctx.mail.captured.filter((m) => m.to === a.s.email || m.to === b.s.email));
    for (const c of a.recovery) expect(mails).not.toContain(c);
  });

  it('a reset cannot be proposed for someone without 2FA, and approval requires an eligible checker', async () => {
    const sa = await newStaff(ctx, ['super_admin'], 'mfah-r1');
    const noMfa = await newUser(ctx, 'mfah-r2');
    await grantStaffRole(ctx, noMfa.userId, 'support');
    const r = await http(ctx).post(`/api/v1/admin/staff/${noMfa.userId}/reset-mfa`).set(bearer(sa)).send({ reason: 'nothing to reset here' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('MFA_NOT_ENABLED');
    const compliance = await newStaff(ctx, ['compliance'], 'mfah-r3'); // not a §5.4 maker for this action
    const t = await enrolledStaff('support');
    expect((await http(ctx).post(`/api/v1/admin/staff/${t.s.userId}/reset-mfa`).set(bearer(compliance)).send({ reason: 'not my role' })).status).toBe(403);
  });

  it('regenerating needs step-up and revokes the old unused codes', async () => {
    const { s, secret, recovery } = await enrolledStaff();
    const signedIn = await verify(await challenge(s), { code: codeAt(secret, 1) });
    const h = { Authorization: `Bearer ${signedIn.body.access_token}` };
    expect((await http(ctx).post(`${API}/mfa/recovery-codes`).set(h).send({})).status).toBe(400);
    expect((await http(ctx).post(`${API}/mfa/recovery-codes`).set(h).send({ password: 'wrong-password-123', totp_code: codeAt(secret, 1) })).status).toBe(401);
    await ctx.owner.user.update({ where: { id: s.userId }, data: { totpLastStep: null } }); // allow the next step-up code in this 30 s window
    const regen = await http(ctx).post(`${API}/mfa/recovery-codes`).set(h).send({ password: PASSWORD, totp_code: codeAt(secret, 0) });
    expect(regen.status).toBe(200);
    expect(regen.body.recovery_codes).toHaveLength(10);
    expect((await verify(await challenge(s), { recovery_code: recovery[2] })).status).toBe(401); // old set revoked
    expect((await verify(await challenge(s), { recovery_code: regen.body.recovery_codes[0] })).status).toBe(200);
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.mfa_recovery_codes_regenerated', resourceId: s.userId } })).toBe(1);
  });

  it('C3: across issue, use, failed use and regeneration, no plaintext code reaches process output, stored responses or audit', async () => {
    const out: string[] = [];
    const grab = (chunk: unknown) => { out.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')); return true; };
    const so = vi.spyOn(process.stdout, 'write').mockImplementation(grab as never);
    const se = vi.spyOn(process.stderr, 'write').mockImplementation(grab as never);
    let issued: string[] = [];
    let s: Session;
    try {
      const e = await enrolledStaff();
      s = e.s;
      expect((await verify(await challenge(s), { recovery_code: 'ZZZZZ-ZZZZZ' })).status).toBe(401); // wrong code
      const used = await verify(await challenge(s), { recovery_code: e.recovery[0] });
      expect(used.status).toBe(200);
      await ctx.owner.user.update({ where: { id: s.userId }, data: { totpLastStep: null } });
      const regen = await http(ctx).post(`${API}/mfa/recovery-codes`).set({ Authorization: `Bearer ${used.body.access_token}` })
        .send({ password: PASSWORD, totp_code: codeAt(e.secret, 0) });
      expect(regen.status).toBe(200);
      issued = [...e.recovery, ...regen.body.recovery_codes];
    } finally {
      so.mockRestore();
      se.mockRestore();
    }
    const logs = out.join('');
    const stored = JSON.stringify(await ctx.owner.idempotencyKey.findMany({ where: { userId: s!.userId } }));
    const audit = JSON.stringify(await ctx.owner.auditLog.findMany({ where: { OR: [{ resourceId: s!.userId }, { actorUserId: s!.userId }] } }));
    const mail = JSON.stringify(ctx.mail.captured.filter((m) => m.to === s!.email));
    expect(issued).toHaveLength(20);
    for (const c of issued) {
      for (const form of [c, c.replace('-', '')]) {
        expect(logs).not.toContain(form);
        expect(stored).not.toContain(form);
        expect(audit).not.toContain(form);
        expect(mail).not.toContain(form);
      }
    }
  });

  it('SPEC-33: a staff 2FA reset is maker-checker; the target cannot approve it; it clears the factor and every session', async () => {
    const maker = await newStaff(ctx, ['super_admin'], 'mfah-mk');
    const checker = await newStaff(ctx, ['super_admin'], 'mfah-ck');
    const target = await newStaff(ctx, ['super_admin'], 'mfah-tg');
    const p = await http(ctx).post(`/api/v1/admin/staff/${target.userId}/reset-mfa`).set(bearer(maker)).send({ reason: 'Lost phone and recovery codes' });
    expect(p.status).toBe(202);
    expect(p.body.eligible_approver_ids).not.toContain(target.userId);
    expect(p.body.eligible_approver_ids).not.toContain(maker.userId);
    // Participants can't propose it either.
    const participant = await newUser(ctx, 'mfah-p');
    expect((await http(ctx).post(`/api/v1/admin/staff/${target.userId}/reset-mfa`).set(bearer(participant)).send({ reason: 'not allowed at all' })).status).toBe(403);
    await ctx.owner.user.update({ where: { id: target.userId }, data: { totpLastStep: null } });
    const self = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(target))
      .send({ password: PASSWORD, totp_code: authenticator.generate(target.secret) });
    expect(self.status).toBe(403);
    await ctx.owner.user.update({ where: { id: checker.userId }, data: { totpLastStep: null } });
    const ok = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(checker))
      .send({ password: PASSWORD, totp_code: authenticator.generate(checker.secret) });
    expect(ok.status).toBe(200);
    const u = await ctx.owner.user.findUniqueOrThrow({ where: { id: target.userId } });
    expect(u.totpEnabledAt).toBeNull();
    expect(u.totpSecretEnc).toBeNull();
    expect(await ctx.owner.userSession.count({ where: { userId: target.userId, revokedAt: null } })).toBe(0);
    expect(await ctx.owner.userRecoveryCode.count({ where: { userId: target.userId, usedAt: null, revokedAt: null } })).toBe(0);
    expect((await http(ctx).get('/api/v1/admin/me').set(bearer(target))).status).toBe(401); // old session no longer valid
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.mfa_reset', resourceId: target.userId } })).toBe(1);
  });
});
