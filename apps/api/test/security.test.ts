import { authenticator } from 'otplib';
import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/platform/config';
import { enrolTotp, grantStaffRole, http, ip, newUser, PASSWORD, startApp, TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => { ctx = await startApp(); });
afterAll(async () => { await ctx.close(); });

describe('Database-level controls (v3.2 §0.2, §9.12, §11.19; IMPL-01)', () => {
  it('S-17: the app role cannot UPDATE or DELETE append-only tables (grant revoked + trigger)', async () => {
    const id = crypto.randomUUID();
    await ctx.appDb.$executeRawUnsafe(`INSERT INTO audit_logs (id, action, resource_type) VALUES ('${id}', 'test.probe', 'test')`);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered' WHERE id = '${id}'`)).rejects.toThrow(/permission denied/i);
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM audit_logs WHERE id = '${id}'`)).rejects.toThrow(/permission denied/i);
    await expect(ctx.appDb.$executeRawUnsafe(`TRUNCATE audit_logs`)).rejects.toThrow(/permission denied/i);
    // Defence in depth: even the owner role is stopped by the trigger.
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered' WHERE id = '${id}'`)).rejects.toThrow(/APPEND_ONLY/);
    for (const t of ['system_settings_versions', 'release_gate_signoffs']) {
      await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM ${t}`)).rejects.toThrow(/permission denied/i);
    }
  });

  it('S-17: the app role cannot change the role/permission catalogue', async () => {
    await expect(ctx.appDb.$executeRawUnsafe(`INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'org_staff' AND p.code = 'deal:accept'`)).rejects.toThrow(/permission denied/i);
  });

  it('IMPL-01: gross_total_tested and threshold_applied are write-once; admin actions cannot be deleted', async () => {
    const maker = await newUser(ctx, 'maker');
    const checker = await newUser(ctx, 'checker');
    const action = await ctx.appDb.adminAction.create({ data: { actionType: 'commission.waive', targetType: 'commission_obligation',
      payload: { amount_paise: '1500000' }, reason: 'synthetic test', makerId: maker.userId } });
    await ctx.appDb.adminAction.update({ where: { id: action.id }, data: { status: 'approved', checkerId: checker.userId,
      checkerAt: new Date(), executedAt: new Date(), grossTotalTested: 1500000n, thresholdApplied: 2500000n } });
    await expect(ctx.appDb.adminAction.update({ where: { id: action.id }, data: { grossTotalTested: 100n } })).rejects.toThrow(/gross_total_tested is immutable/);
    await expect(ctx.appDb.adminAction.update({ where: { id: action.id }, data: { thresholdApplied: 1n } })).rejects.toThrow(/threshold_applied is immutable/);
    await expect(ctx.appDb.adminAction.update({ where: { id: action.id }, data: { executedAt: new Date() } })).rejects.toThrow(/executed_at is set once/);
    await expect(ctx.appDb.adminAction.update({ where: { id: action.id }, data: { payload: { amount_paise: '1' } } })).rejects.toThrow(/immutable/);
    await expect(ctx.appDb.adminAction.delete({ where: { id: action.id } })).rejects.toThrow();
  });

  it('IMPL-01: a Director on a waiver requires gross_total_tested > threshold_applied; values come in pairs', async () => {
    const [m, c, d] = [await newUser(ctx, 'm'), await newUser(ctx, 'c'), await newUser(ctx, 'd')];
    await expect(ctx.appDb.adminAction.create({ data: { actionType: 'commission.waive', targetType: 'commission_obligation',
      payload: {}, reason: 'x', makerId: m.userId, checkerId: c.userId, directorId: d.userId,
      grossTotalTested: 1000n, thresholdApplied: 2500000n } })).rejects.toThrow(/b9_director_check/);
    await expect(ctx.appDb.adminAction.create({ data: { actionType: 'commission.waive', targetType: 'commission_obligation',
      payload: {}, reason: 'x', makerId: m.userId, grossTotalTested: 1000n } })).rejects.toThrow(/b9_pair_check/);
    await expect(ctx.appDb.adminAction.create({ data: { actionType: 'commission.waive', targetType: 'commission_obligation',
      payload: {}, reason: 'x', makerId: m.userId, checkerId: c.userId, directorId: d.userId,
      grossTotalTested: 2700000n, thresholdApplied: 2500000n } })).resolves.toBeDefined();
  });

  it('MC-01 (DB layer): maker, checker and director must be different people', async () => {
    const m = await newUser(ctx, 'mc');
    await expect(ctx.appDb.adminAction.create({ data: { actionType: 'org.revoke_verification', targetType: 'organization',
      payload: {}, reason: 'x', makerId: m.userId, checkerId: m.userId } })).rejects.toThrow(/distinct_people/);
  });

  it('L-02: a status value outside the §11 list is rejected by the CHECK constraint', async () => {
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE users SET status = 'superuser' WHERE false OR id IN (SELECT id FROM users LIMIT 1)`))
      .rejects.toThrow(/users_status_check/);
    await expect(ctx.appDb.organization.create({ data: { orgType: 'aggregator', legalName: 'X', verificationStatus: 'approved',
      gstinExemptionReason: 'synthetic: isolate the status CHECK' } })).rejects.toThrow(/verification_status_check/);
    await expect(ctx.appDb.organization.create({ data: { orgType: 'aggregator', legalName: 'X', status: 'deleted' } }))
      .rejects.toThrow(/organizations_status_check/);
  });
});

describe('Admin access (S-04) and platform guards', () => {
  it('S-04: participants get 403 on /admin; staff without a 2FA session get 403; staff with TOTP get in', async () => {
    const participant = await newUser(ctx, 'participant');
    expect((await http(ctx).get('/api/v1/admin/me').set('Authorization', `Bearer ${participant.token}`)).status).toBe(403);

    const staff = await newUser(ctx, 'staff');
    await grantStaffRole(ctx, staff.userId, 'compliance');
    const noMfa = await http(ctx).get('/api/v1/admin/me').set('Authorization', `Bearer ${staff.token}`);
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.error.code).toBe('MFA_REQUIRED');

    const secret = await enrolTotp(ctx, staff);
    // Enrolling doesn't upgrade the password-only session.
    expect((await http(ctx).get('/api/v1/admin/me').set('Authorization', `Bearer ${staff.token}`)).status).toBe(403);

    const step1 = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email: staff.email, password: PASSWORD });
    expect(step1.body.mfa_required).toBe(true);
    const bad = await http(ctx).post('/api/v1/auth/mfa/verify').set('x-test-client-ip', ip()).send({ challenge_id: step1.body.challenge_id, code: '000000' });
    expect(bad.status).toBe(401);
    const step2 = await http(ctx).post('/api/v1/auth/mfa/verify').set('x-test-client-ip', ip())
      .send({ challenge_id: step1.body.challenge_id, code: authenticator.generate(secret) });
    expect(step2.status).toBe(200);
    const ok = await http(ctx).get('/api/v1/admin/me').set('Authorization', `Bearer ${step2.body.access_token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.roles).toEqual(['compliance']);
    expect(ok.body.permissions).toContain('verify:org');
    expect(ok.body.permissions).not.toContain('staff:manage');
  });

  it('Independent Reviewer and Director hold no permission strings (§5.8)', async () => {
    const rows = await ctx.owner.role.findMany({ where: { code: { in: ['independent_reviewer', 'director'] } }, include: { permissions: true } });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.permissions).toHaveLength(0);
  });

  it('expired temporary staff grants are ignored (MC-07 groundwork)', async () => {
    const s = await newUser(ctx, 'temp');
    const r = await ctx.owner.role.findUniqueOrThrow({ where: { code: 'independent_reviewer' } });
    await ctx.owner.platformStaffRole.create({ data: { userId: s.userId, roleId: r.id, expiresAt: new Date(Date.now() - 1000) } });
    const res = await http(ctx).get('/api/v1/admin/me').set('Authorization', `Bearer ${s.token}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('unauthenticated and forged tokens are rejected with 401 and the uniform error format', async () => {
    const none = await http(ctx).get('/api/v1/me');
    expect(none.status).toBe(401);
    expect(none.body).toEqual({ error: { code: 'UNAUTHENTICATED', message: expect.any(String), request_id: expect.any(String) } });
    const forged = await http(ctx).get('/api/v1/me').set('Authorization', 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.');
    expect(forged.status).toBe(401);
    expect(none.headers['x-request-id']).toBeDefined();
  });

  it('environment guard: APP_ENV=production refuses to start (G2 not met)', () => {
    expect(() => loadConfig({ APP_ENV: 'production' } as never)).toThrow(/production is not authorised/);
  });
});
