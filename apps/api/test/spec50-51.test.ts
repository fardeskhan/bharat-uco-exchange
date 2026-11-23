import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createOrg, http, newUser, Session, startApp, TestCtx } from './helpers';
import { as, collectionWorld, CollectionWorld, ROLE } from './helpers-m2';

// SPEC-50 (permissions per membership in GET /me) and SPEC-51 (GET /orgs/:id/collection-agents), approved by COSMY
// for M4 Increment 2. Frontend visibility is guidance only: the last block calls the API directly, bypassing any UI.

const API = '/api/v1';
const FINANCE = '0195f000-0000-7000-8000-000000000103';

let ctx: TestCtx;
let w: CollectionWorld;
let staff: Session;
let finance: Session;
beforeAll(async () => {
  ctx = await startApp();
  w = await collectionWorld(ctx, 's51');
  staff = await newUser(ctx, 's51staff');
  finance = await newUser(ctx, 's51fin');
  await ctx.owner.organizationMember.createMany({ data: [
    { orgId: w.agg.id, userId: staff.userId, roleId: ROLE.staff, status: 'active', joinedAt: new Date() },
    { orgId: w.agg.id, userId: finance.userId, roleId: FINANCE, status: 'active', joinedAt: new Date() },
  ] });
});
afterAll(async () => { await ctx.close(); });

/** The grants as stored in role_permissions: the single source of truth for both the guard and /me. */
async function grants(roleId: string): Promise<string[]> {
  const rows = await ctx.owner.rolePermission.findMany({ where: { roleId }, include: { permission: true } });
  return rows.map((r) => r.permission.code).sort();
}

describe('SPEC-50: my_permissions per membership in GET /me', () => {
  it('returns each membership\'s live role grants, matching role_permissions and GET /orgs/:id', async () => {
    for (const [s, roleId, code] of [[w.aggOwner, ROLE.owner, 'org_owner'], [staff, ROLE.staff, 'org_staff'],
      [finance, FINANCE, 'org_finance_staff'], [w.agent, ROLE.agent, 'collection_agent']] as const) {
      const me = await http(ctx).get(`${API}/me`).set(bearer(s));
      expect(me.status).toBe(200);
      const m = me.body.organizations.find((o: { org_id: string }) => o.org_id === w.agg.id);
      expect(m.role).toBe(code);
      const expected = await grants(roleId);
      expect(expected.length).toBeGreaterThan(0);
      expect(m.my_permissions).toEqual(expected);
      const org = await http(ctx).get(`${API}/orgs/${w.agg.id}`).set(as(s, w.agg.id));
      expect(org.status).toBe(200);
      expect(org.body.my_role).toBe(code);
      expect(org.body.my_permissions).toEqual(expected); // retained on GET /orgs/:id (SPEC-50)
    }
  });

  it('lists permissions separately per org for a user with two memberships', async () => {
    const own = await createOrg(ctx, staff, 'buyer');
    const me = await http(ctx).get(`${API}/me`).set(bearer(staff));
    const byOrg = new Map(me.body.organizations.map((o: { org_id: string; my_permissions: string[] }) => [o.org_id, o.my_permissions]));
    expect(byOrg.get(own.id)).toEqual(await grants(ROLE.owner));
    expect(byOrg.get(w.agg.id)).toEqual(await grants(ROLE.staff));
  });

  it('drops a membership (and its permissions) as soon as it is removed', async () => {
    const temp = await newUser(ctx, 's50temp');
    const m = await ctx.owner.organizationMember.create({ data: { orgId: w.agg.id, userId: temp.userId, roleId: ROLE.staff, status: 'active', joinedAt: new Date() } });
    expect((await http(ctx).get(`${API}/me`).set(bearer(temp))).body.organizations).toHaveLength(1);
    await ctx.owner.organizationMember.update({ where: { id: m.id }, data: { status: 'removed', removedAt: new Date() } });
    expect((await http(ctx).get(`${API}/me`).set(bearer(temp))).body.organizations).toHaveLength(0);
  });
});

describe('SPEC-51: GET /orgs/:id/collection-agents', () => {
  const url = () => `${API}/orgs/${w.agg.id}/collection-agents`;

  it('owner and org_staff (collection:manage) get user_id and name only; nothing else leaks', async () => {
    for (const s of [w.aggOwner, staff]) {
      const res = await http(ctx).get(url()).set(as(s, w.agg.id));
      expect(res.status).toBe(200);
      expect(res.body).toContainEqual({ user_id: w.agent.userId, name: expect.any(String) });
      for (const row of res.body) expect(Object.keys(row).sort()).toEqual(['name', 'user_id']);
      expect(JSON.stringify(res.body)).not.toContain('@');
      const ids = res.body.map((r: { user_id: string }) => r.user_id);
      expect(ids).not.toContain(w.aggOwner.userId);
      expect(ids).not.toContain(staff.userId);
      expect(ids).not.toContain(finance.userId);
    }
  });

  it('applies the active-agent rule: invited, removed, inactive-account and other-org agents are excluded', async () => {
    const suspended = await newUser(ctx, 's51susp');
    const removed = await newUser(ctx, 's51rem');
    const locked = await newUser(ctx, 's51lock');
    const otherOwner = await newUser(ctx, 's51oown');
    const elsewhere = await newUser(ctx, 's51else'); // an agent of another org (not its owner: one membership per user and org)
    const otherOrg = await createOrg(ctx, otherOwner, 'aggregator');
    await ctx.owner.organizationMember.createMany({ data: [
      { orgId: w.agg.id, userId: suspended.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() },
      { orgId: w.agg.id, userId: removed.userId, roleId: ROLE.agent, status: 'removed', joinedAt: new Date(), removedAt: new Date() },
      { orgId: w.agg.id, userId: locked.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() },
      { orgId: w.agg.id, userId: null, roleId: ROLE.agent, status: 'invited', invitedEmail: `pending.${crypto.randomBytes(4).toString('hex')}@example.test` },
      { orgId: otherOrg.id, userId: elsewhere.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() },
    ] });
    await ctx.owner.user.update({ where: { id: suspended.userId }, data: { status: 'suspended' } });
    await ctx.owner.user.update({ where: { id: locked.userId }, data: { status: 'locked' } });
    const res = await http(ctx).get(url()).set(as(w.aggOwner, w.agg.id));
    expect(res.status).toBe(200);
    expect(res.body.map((r: { user_id: string }) => r.user_id)).toEqual([w.agent.userId]);
  });

  it('scheduling enforces the same rule: an agent whose account is suspended is AGENT_NOT_ELIGIBLE', async () => {
    const susp = await newUser(ctx, 's51sched');
    await ctx.owner.organizationMember.create({ data: { orgId: w.agg.id, userId: susp.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() } });
    await ctx.owner.user.update({ where: { id: susp.userId }, data: { status: 'suspended' } });
    const r = await http(ctx).post(`${API}/collections`).set(as(w.genOwner, w.gen.id)).set('Idempotency-Key', crypto.randomUUID())
      .send({ site_id: w.siteId, est_qty: '20.000', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-25' });
    expect(r.status).toBe(201);
    expect((await http(ctx).post(`${API}/collections/${r.body.id}/accept`).set(as(w.aggOwner, w.agg.id))).status).toBe(200);
    const slot = { slot_start: '2026-11-25T10:00:00+05:30', slot_end: '2026-11-25T12:00:00+05:30' };
    const bad = await http(ctx).post(`${API}/collections/${r.body.id}/schedule`).set(as(w.aggOwner, w.agg.id)).send({ ...slot, agent_user_id: susp.userId });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('AGENT_NOT_ELIGIBLE');
    const good = await http(ctx).post(`${API}/collections/${r.body.id}/schedule`).set(as(w.aggOwner, w.agg.id)).send({ ...slot, agent_user_id: w.agent.userId });
    expect(good.status).toBe(200);
  });

  it('finance staff and collection agents (no collection:manage) get 403', async () => {
    for (const s of [finance, w.agent]) {
      const res = await http(ctx).get(url()).set(as(s, w.agg.id));
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('cross-organization access is 404, with or without a matching X-Org-Id', async () => {
    const outsider = await newUser(ctx, 's51out');
    const theirs = await createOrg(ctx, outsider, 'aggregator');
    for (const res of await Promise.all([
      http(ctx).get(url()).set(as(outsider, w.agg.id)),
      http(ctx).get(url()).set(as(outsider, theirs.id)),
      http(ctx).get(url()).set(bearer(outsider)),
      http(ctx).get(`${API}/orgs/${theirs.id}/collection-agents`).set(as(w.aggOwner, w.agg.id)),
    ])) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('unauthenticated requests are 401', async () => {
    const res = await http(ctx).get(url()).set('X-Org-Id', w.agg.id);
    expect(res.status).toBe(401);
  });

  it('GET /orgs/:id/members stays owner-only: org_staff, finance and agents get 403', async () => {
    expect((await http(ctx).get(`${API}/orgs/${w.agg.id}/members`).set(as(w.aggOwner, w.agg.id))).status).toBe(200);
    for (const s of [staff, finance, w.agent]) {
      expect((await http(ctx).get(`${API}/orgs/${w.agg.id}/members`).set(as(s, w.agg.id))).status).toBe(403);
    }
  });
});

describe('UI visibility is not authorization: direct API calls are refused for roles the UI hides actions from', () => {
  it('finance staff cannot schedule, manage inventory, create offers or invite; agents cannot invite or read members', async () => {
    const attempts: [Session, () => ReturnType<ReturnType<typeof http>['post']>][] = [
      [finance, () => http(ctx).post(`${API}/collections/${crypto.randomUUID()}/schedule`).set(as(finance, w.agg.id))
        .send({ slot_start: '2026-11-25T10:00:00+05:30', slot_end: '2026-11-25T12:00:00+05:30', agent_user_id: w.agent.userId })],
      [finance, () => http(ctx).post(`${API}/orgs/${w.agg.id}/members`).set(as(finance, w.agg.id)).send({ email: 'x@example.test', role: 'org_staff' })],
      [w.agent, () => http(ctx).post(`${API}/orgs/${w.agg.id}/members`).set(as(w.agent, w.agg.id)).send({ email: 'y@example.test', role: 'org_staff' })],
      [staff, () => http(ctx).patch(`${API}/orgs/${w.agg.id}`).set(as(staff, w.agg.id)).send({ trade_name: 'Not allowed' })],
    ];
    for (const [, call] of attempts) {
      const res = await call();
      expect(res.status).toBe(403);
    }
    const inv = await http(ctx).get(`${API}/lots`).set(as(finance, w.agg.id));
    expect(inv.status).toBe(403);
    const offer = await http(ctx).post(`${API}/offers`).set(as(finance, w.agg.id)).set('Idempotency-Key', crypto.randomUUID()).send({});
    expect(offer.status).toBe(403);
  });
});
