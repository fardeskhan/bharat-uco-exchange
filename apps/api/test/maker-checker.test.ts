import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminActionsService } from '../src/modules/admin/actions/admin-actions.service';
import { bearer, createOrg, http, newStaff, newUser, reauth, startApp, StaffSession, TestCtx } from './helpers';

let ctx: TestCtx;
let sa1: StaffSession; // Super Admin (maker for role grants)
let sa2: StaffSession; // Super Admin (checker)
let ir: StaffSession;  // Independent Reviewer
let comp: StaffSession; // Compliance (maker for org suspension)

beforeAll(async () => {
  ctx = await startApp();
  sa1 = await newStaff(ctx, ['super_admin'], 'sa1');
  sa2 = await newStaff(ctx, ['super_admin'], 'sa2');
  ir = await newStaff(ctx, ['independent_reviewer'], 'ir');
  comp = await newStaff(ctx, ['compliance'], 'comp');
});
afterAll(async () => { await ctx.close(); });

async function proposeGrant(maker: StaffSession, userId: string, role: string, extra: Record<string, unknown> = {}) {
  return http(ctx).post(`/api/v1/admin/staff/${userId}/roles`).set(bearer(maker)).send({ role, reason: 'Synthetic test grant', ...extra });
}

async function proposeSuspend(orgId: string) {
  return http(ctx).post(`/api/v1/admin/orgs/${orgId}/suspend`).set(bearer(comp)).send({ reason: 'Synthetic suspension test' });
}

describe('Maker-checker engine (v3.2 §5.4–§5.7, §11.19)', () => {
  it('a grant goes pending with an eligibility snapshot that excludes the maker and the grantee, then executes on approval', async () => {
    const target = await newUser(ctx, 'grantee');
    const p = await proposeGrant(sa1, target.userId, 'finance');
    expect(p.status).toBe(202);
    expect(p.body.status).toBe('pending');
    expect(p.body.eligible_approver_ids).toEqual(expect.arrayContaining([sa2.userId, ir.userId]));
    expect(p.body.eligible_approver_ids).not.toContain(sa1.userId);
    expect(p.body.eligible_approver_ids).not.toContain(target.userId);
    expect(await ctx.owner.platformStaffRole.count({ where: { userId: target.userId } })).toBe(0); // no effect before approval

    const inbox = await http(ctx).get('/api/v1/admin/actions?mine_to_approve=true').set(bearer(sa2));
    expect(inbox.body.map((a: { id: string }) => a.id)).toContain(p.body.id);

    const ok = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('approved');
    expect(ok.body.executed_at).not.toBeNull();
    const grant = await ctx.owner.platformStaffRole.findFirstOrThrow({ where: { userId: target.userId } });
    expect(grant.grantedBy).toBe(sa1.userId);
    expect(grant.approvedBy).toBe(sa2.userId);
    expect(grant.adminActionId).toBe(p.body.id);
    for (const action of ['admin_action.created', 'admin_action.approved', 'staff.role_granted']) {
      expect(await ctx.owner.auditLog.count({ where: { action, OR: [{ resourceId: p.body.id }, { resourceId: target.userId }] } })).toBeGreaterThan(0);
    }
  });

  it('MC-01: the maker cannot approve their own action (403); the action stays pending', async () => {
    const target = await newUser(ctx, 'g2');
    const p = await proposeGrant(sa1, target.userId, 'support');
    const self = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa1)).send(await reauth(sa1));
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('NOT_ELIGIBLE');
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe('pending');
  });

  it('the grantee can never approve their own grant', async () => {
    const p = await proposeGrant(sa1, ir.userId, 'director');
    const res = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(ir)).send(await reauth(ir));
    expect(res.status).toBe(403);
  });

  it('approval needs step-up re-authentication (password + TOTP); failures are audited and change nothing', async () => {
    const target = await newUser(ctx, 'g3');
    const p = await proposeGrant(sa1, target.userId, 'support');
    const bad = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send({ password: 'wrong-password-1', totp_code: '123456' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('REAUTH_FAILED');
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe('pending');
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.reauth_failed', resourceId: sa2.userId } })).toBeGreaterThan(0);
  });

  it('CON-03 / D4: approving twice executes once; concurrent approvals → exactly one succeeds', async () => {
    const t1 = await newUser(ctx, 'g4');
    const p1 = await proposeGrant(sa1, t1.userId, 'support');
    expect((await http(ctx).post(`/api/v1/admin/actions/${p1.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2))).status).toBe(200);
    const again = await http(ctx).post(`/api/v1/admin/actions/${p1.body.id}/approve`).set(bearer(ir)).send(await reauth(ir));
    expect(again.status).toBe(409);
    expect(await ctx.owner.platformStaffRole.count({ where: { userId: t1.userId } })).toBe(1);

    const t2 = await newUser(ctx, 'g5');
    const p2 = await proposeGrant(sa1, t2.userId, 'support');
    const [a, b] = await Promise.all([
      http(ctx).post(`/api/v1/admin/actions/${p2.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2)),
      http(ctx).post(`/api/v1/admin/actions/${p2.body.id}/approve`).set(bearer(ir)).send(await reauth(ir)),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await ctx.owner.platformStaffRole.count({ where: { userId: t2.userId } })).toBe(1);
  });

  it('only the maker roles in §5.4 can propose: Compliance cannot grant staff roles (403)', async () => {
    const t = await newUser(ctx, 'g6');
    const res = await http(ctx).post(`/api/v1/admin/staff/${t.userId}/roles`).set(bearer(comp)).send({ role: 'support', reason: 'Not allowed' });
    expect(res.status).toBe(403);
  });

  it('MC-02: a checker who is a member of the party org, or past member within 12 months, or has a declared conflict → 403 CONFLICT_OF_INTEREST', async () => {
    const owner = await newUser(ctx, 'party');
    const org = await createOrg(ctx, owner, 'buyer');

    // sa2 is a current member of the org
    const roleOwnerStaff = '0195f000-0000-7000-8000-000000000102';
    const m = await ctx.owner.organizationMember.create({ data: { orgId: org.id, userId: sa2.userId, roleId: roleOwnerStaff, status: 'active' } });
    const p = await proposeSuspend(org.id);
    expect(p.status).toBe(202);
    expect(p.body.eligible_approver_ids).not.toContain(sa2.userId);
    const r1 = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(r1.status).toBe(403);
    expect(r1.body.error.code).toBe('CONFLICT_OF_INTEREST');

    // removed 3 months ago: still within the 12-month look-back
    await ctx.owner.organizationMember.update({ where: { id: m.id }, data: { status: 'removed', removedAt: new Date(Date.now() - 90 * 86400_000) } });
    const r2 = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(r2.body.error.code).toBe('CONFLICT_OF_INTEREST');

    // IR declares a conflict through the API
    const d = await http(ctx).post('/api/v1/admin/staff/conflicts').set(bearer(ir)).send({ org_id: org.id, kind: 'family', note: 'synthetic' });
    expect(d.status).toBe(201);
    const r3 = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(ir)).send(await reauth(ir));
    expect(r3.body.error.code).toBe('CONFLICT_OF_INTEREST');
    // Ending the conflict restores eligibility
    await http(ctx).post(`/api/v1/admin/staff/conflicts/${d.body.id}/end`).set(bearer(ir)).send({ reason: 'Relationship ended (synthetic)' });
    const r4 = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(ir)).send(await reauth(ir));
    expect(r4.status).toBe(200);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe('suspended');
  });

  it('only a Super Admin may declare a conflict for someone else', async () => {
    const owner = await newUser(ctx, 'party2');
    const org = await createOrg(ctx, owner, 'buyer');
    const res = await http(ctx).post('/api/v1/admin/staff/conflicts').set(bearer(comp)).send({ org_id: org.id, kind: 'other', user_id: sa2.userId });
    expect(res.status).toBe(403);
  });

  it('ADM-03: approval after the target changed → 409 STALE_ACTION, status stale, no effect executed', async () => {
    const owner = await newUser(ctx, 'stale');
    const org = await createOrg(ctx, owner, 'aggregator');
    const p = await proposeSuspend(org.id);
    const r = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/restrict`).set(bearer(comp)).send({ reason: 'Restricted meanwhile (synthetic)' });
    expect(r.status).toBe(200);
    const res = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STALE_ACTION');
    const a = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } });
    expect(a.status).toBe('stale');
    expect(a.executedAt).toBeNull();
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe('restricted');
  });

  it('rejection needs an eligible checker and a reason; the record is unchanged', async () => {
    const owner = await newUser(ctx, 'rej');
    const org = await createOrg(ctx, owner, 'buyer');
    const p = await proposeSuspend(org.id);
    expect((await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/reject`).set(bearer(comp))
      .send({ reason: 'Maker cannot reject', ...(await reauth(comp)) })).status).toBe(403);
    const res = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/reject`).set(bearer(sa2))
      .send({ reason: 'Insufficient grounds (synthetic)', ...(await reauth(sa2)) });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('rejected');
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe('active');
  });

  it('SVC-09 (§13.12): a rejection needs 2FA re-authentication, like an approval; without it nothing changes', async () => {
    const owner = await newUser(ctx, 'rej2');
    const org = await createOrg(ctx, owner, 'buyer');
    const p = await proposeSuspend(org.id);
    const url = `/api/v1/admin/actions/${p.body.id}/reject`;
    // No credentials at all: refused by validation before anything is decided.
    expect((await http(ctx).post(url).set(bearer(sa2)).send({ reason: 'No step-up given (synthetic)' })).status).toBe(400);
    // A wrong password with a current code: 401 REAUTH_FAILED, audited.
    const bad = await http(ctx).post(url).set(bearer(sa2)).send({ reason: 'Wrong password (synthetic)', ...(await reauth(sa2)), password: 'not-the-password-1' });
    expect([bad.status, bad.body.error.code]).toEqual([401, 'REAUTH_FAILED']);
    // A malformed code: 400.
    expect((await http(ctx).post(url).set(bearer(sa2)).send({ reason: 'Bad code (synthetic)', password: 'x', totp_code: '12ab56' })).status).toBe(400);
    const a = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } });
    expect([a.status, a.checkerId]).toEqual(['pending', null]);
    expect(await ctx.owner.auditLog.count({ where: { action: 'user.reauth_failed', resourceId: sa2.userId } })).toBeGreaterThan(0);
    // With step-up, the same checker can reject.
    const ok = await http(ctx).post(url).set(bearer(sa2)).send({ reason: 'Insufficient grounds (synthetic)', ...(await reauth(sa2)) });
    expect([ok.status, ok.body.status]).toEqual([200, 'rejected']);
  });

  it('MC-07: an expired temporary Independent Reviewer grant can no longer approve', async () => {
    const tmp = await newStaff(ctx, ['support'], 'tempir'); // a staff account; support is not an eligible checker
    const role = await ctx.owner.role.findUniqueOrThrow({ where: { code: 'independent_reviewer' } });
    const g = await ctx.owner.platformStaffRole.create({ data: { userId: tmp.userId, roleId: role.id, expiresAt: new Date(Date.now() + 3600_000) } });
    const t = await newUser(ctx, 'g7');
    const p = await proposeGrant(sa1, t.userId, 'support');
    await ctx.owner.platformStaffRole.update({ where: { id: g.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(tmp)).send(await reauth(tmp));
    expect(res.status).toBe(403);
  });

  it('IR and Director see only actions they are asked to decide; unrelated actions are 404', async () => {
    const director = await newStaff(ctx, ['director'], 'dir');
    const t = await newUser(ctx, 'g8');
    const p = await proposeGrant(sa1, t.userId, 'support');
    expect((await http(ctx).get(`/api/v1/admin/actions/${p.body.id}`).set(bearer(director))).status).toBe(404);
    expect((await http(ctx).get(`/api/v1/admin/actions/${p.body.id}`).set(bearer(ir))).status).toBe(200);
  });
});

describe('Escalation, expiry and external review (P-07, §5.7; MC-05, MC-06, ADM-01, ADM-02)', () => {
  it('MC-05: nobody eligible → external_review_required at creation; record unchanged; never expires (ADM-02)', async () => {
    const owner = await newUser(ctx, 'nobody');
    const org = await createOrg(ctx, owner, 'buyer');
    const eligibleRoles = await ctx.owner.role.findMany({ where: { code: { in: ['super_admin', 'independent_reviewer'] } } });
    const holders = await ctx.owner.platformStaffRole.findMany({ where: { roleId: { in: eligibleRoles.map((r) => r.id) }, revokedAt: null } });
    for (const uid of new Set(holders.map((h) => h.userId))) {
      await ctx.owner.staffConflict.create({ data: { userId: uid, orgId: org.id, kind: 'other', declaredBy: uid } });
    }
    const p = await proposeSuspend(org.id);
    expect(p.status).toBe(202);
    expect(p.body.status).toBe('external_review_required');
    expect(p.body.eligible_approver_ids).toEqual([]);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe('active');

    const svc = ctx.app.get(AdminActionsService);
    await svc.runEscalation(new Date(Date.now() + 30 * 86400_000));
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe('external_review_required');
  });

  it('MC-06 + ADM-01: 48h without a decision → escalated with notifications; 7 days later → expired; record unchanged', async () => {
    const owner = await newUser(ctx, 'esc');
    const org = await createOrg(ctx, owner, 'generator');
    const p = await proposeSuspend(org.id);
    const svc = ctx.app.get(AdminActionsService);

    await svc.runEscalation(new Date(Date.now() + 47 * 3600_000));
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe('pending');

    const t1 = new Date(Date.now() + 49 * 3600_000);
    await svc.runEscalation(t1);
    const esc = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } });
    expect(esc.status).toBe('escalated');
    expect(ctx.mail.captured.some((m) => m.template === 'admin_action_escalated' && m.data.action_id === p.body.id && m.to === sa1.email)).toBe(true);
    expect(ctx.mail.captured.some((m) => m.template === 'admin_action_escalated' && m.data.action_id === p.body.id && m.to === ir.email)).toBe(true);

    await svc.runEscalation(new Date(t1.getTime() + 7 * 86400_000 + 3600_000));
    const exp = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } });
    expect(exp.status).toBe('expired');
    expect(exp.executedAt).toBeNull();
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).status).toBe('active');
    expect(await ctx.owner.auditLog.count({ where: { resourceId: p.body.id, action: { in: ['admin_action.escalated', 'admin_action.expired'] } } })).toBe(2);
    // An expired action can't be approved.
    expect((await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2))).status).toBe(409);
  });

  it('SVC-08: escalation notifies Super Admins and eligible Independent Reviewers only; a conflicted reviewer is neither told nor able to open it', async () => {
    const owner = await newUser(ctx, 'svc8');
    const org = await createOrg(ctx, owner, 'generator');
    const conflicted = await newStaff(ctx, ['independent_reviewer'], 'svc8irx');
    await ctx.owner.staffConflict.create({ data: { userId: conflicted.userId, orgId: org.id, kind: 'other', declaredBy: conflicted.userId } });
    const p = await proposeSuspend(org.id);
    expect(p.body.eligible_approver_ids).not.toContain(conflicted.userId);
    const svc = ctx.app.get(AdminActionsService);
    await svc.runEscalation(new Date(Date.now() + 49 * 3600_000));
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe('escalated');
    const mails = ctx.mail.captured.filter((m) => m.template === 'admin_action_escalated' && m.data.action_id === p.body.id);
    expect(mails.some((m) => m.to === sa1.email)).toBe(true);
    expect(mails.some((m) => m.to === ir.email)).toBe(true); // eligible reviewer
    expect(mails.some((m) => m.to === conflicted.email)).toBe(false);
    expect((await http(ctx).get(`/api/v1/admin/actions/${p.body.id}`).set(bearer(conflicted))).status).toBe(404);
  });

  it('SVC-08: an appointed reviewer is notified once eligibility is recorded, and only then can open the action', async () => {
    const owner = await newUser(ctx, 'svc8b');
    const org = await createOrg(ctx, owner, 'buyer');
    const roles = await ctx.owner.role.findMany({ where: { code: { in: ['super_admin', 'independent_reviewer'] } } });
    const holders = await ctx.owner.platformStaffRole.findMany({ where: { roleId: { in: roles.map((r) => r.id) }, revokedAt: null } });
    for (const uid of new Set(holders.map((h) => h.userId))) {
      await ctx.owner.staffConflict.create({ data: { userId: uid, orgId: org.id, kind: 'other', declaredBy: uid } });
    }
    const p = await proposeSuspend(org.id);
    expect(p.body.status).toBe('external_review_required');
    // COSMY appoints a temporary Independent Reviewer (§5.7); before the hourly refresh records eligibility, they cannot open it.
    const appointed = await newStaff(ctx, ['independent_reviewer'], 'svc8app');
    expect((await http(ctx).get(`/api/v1/admin/actions/${p.body.id}`).set(bearer(appointed))).status).toBe(404);
    const svc = ctx.app.get(AdminActionsService);
    await svc.runEscalation(new Date(Date.now() + 3600_000));
    const a = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: p.body.id } });
    expect(a.eligibleApproverIds).toContain(appointed.userId);
    expect(ctx.mail.captured.some((m) => m.template === 'admin_action_assigned' && m.data.action_id === p.body.id && m.to === appointed.email)).toBe(true);
    expect((await http(ctx).get(`/api/v1/admin/actions/${p.body.id}`).set(bearer(appointed))).status).toBe(200);
    // A second refresh does not notify again.
    const before = ctx.mail.captured.filter((m) => m.template === 'admin_action_assigned' && m.data.action_id === p.body.id).length;
    await svc.runEscalation(new Date(Date.now() + 2 * 3600_000));
    expect(ctx.mail.captured.filter((m) => m.template === 'admin_action_assigned' && m.data.action_id === p.body.id).length).toBe(before);
  });
});
