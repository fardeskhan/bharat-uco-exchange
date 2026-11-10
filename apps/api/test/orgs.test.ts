import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CryptoService } from '../src/platform/crypto.service';
import { createOrg, http, login, newUser, register, startApp, syntheticPan, TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => { ctx = await startApp(); });
afterAll(async () => { await ctx.close(); });

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('Organizations and org isolation (v3.2 §5.1, §11.2, §13.3)', () => {
  it('creates an org with the creator as the single owner, a profile row, encrypted PAN and an audit row', async () => {
    const s = await newUser(ctx, 'owner');
    const org = await createOrg(ctx, s, 'generator');
    const row = await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id }, include: { generator: true, members: true } });
    expect(row.verificationStatus).toBe('draft');
    expect(row.generator).not.toBeNull();
    expect(row.members).toHaveLength(1);
    expect(row.panEnc).toMatch(/^v1\./); // AES-256-GCM, never plaintext
    expect(row.panHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await ctx.owner.auditLog.count({ where: { action: 'org.created', resourceId: org.id } })).toBe(1);
    const view = await http(ctx).get(`/api/v1/orgs/${org.id}`).set(auth(s.token)).set('X-Org-Id', org.id);
    expect(view.status).toBe(200);
    expect(view.body.my_role).toBe('org_owner');
    expect(view.body.pan_masked).toMatch(/^•{5}\d{4}[A-Z]$/);
    expect(JSON.stringify(view.body)).not.toContain('pan_enc');
  });

  it('S-01: another org\'s resources return 404 on every org route (no existence leak)', async () => {
    const a = await newUser(ctx, 'a');
    const b = await newUser(ctx, 'b');
    const orgA = await createOrg(ctx, a, 'generator');
    const orgB = await createOrg(ctx, b, 'generator');
    const attempts = [
      http(ctx).get(`/api/v1/orgs/${orgA.id}`).set(auth(b.token)).set('X-Org-Id', orgA.id),
      http(ctx).get(`/api/v1/orgs/${orgA.id}`).set(auth(b.token)).set('X-Org-Id', orgB.id),
      http(ctx).get(`/api/v1/orgs/${orgA.id}`).set(auth(b.token)),
      http(ctx).patch(`/api/v1/orgs/${orgA.id}`).set(auth(b.token)).set('X-Org-Id', orgA.id).send({ trade_name: 'Hijack' }),
      http(ctx).get(`/api/v1/orgs/${orgA.id}/sites`).set(auth(b.token)).set('X-Org-Id', orgA.id),
      http(ctx).post(`/api/v1/orgs/${orgA.id}/sites`).set(auth(b.token)).set('X-Org-Id', orgA.id)
        .send({ name: 'Bad', address: 'Somewhere 123', pincode: '431001' }),
      http(ctx).get(`/api/v1/orgs/${orgA.id}/members`).set(auth(b.token)).set('X-Org-Id', orgA.id),
      http(ctx).get(`/api/v1/orgs/${crypto.randomUUID()}`).set(auth(b.token)).set('X-Org-Id', orgB.id),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    const untouched = await ctx.owner.organization.findUniqueOrThrow({ where: { id: orgA.id } });
    expect(untouched.tradeName).toBeNull();
  });

  it('S-02: an org_id query parameter is ignored; only the caller\'s own org data is returned', async () => {
    const a = await newUser(ctx, 'a2');
    const b = await newUser(ctx, 'b2');
    const orgA = await createOrg(ctx, a, 'generator');
    const orgB = await createOrg(ctx, b, 'generator');
    await http(ctx).post(`/api/v1/orgs/${orgA.id}/sites`).set(auth(a.token)).set('X-Org-Id', orgA.id)
      .send({ name: 'A kitchen', address: 'Plot 1, MIDC Chikalthana', pincode: '431006' });
    const res = await http(ctx).get(`/api/v1/orgs/${orgB.id}/sites?org_id=${orgA.id}`).set(auth(b.token)).set('X-Org-Id', orgB.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('S-03: server-owned or unknown fields in a body are rejected with 400 UNKNOWN_FIELD', async () => {
    const s = await newUser(ctx, 's3');
    const res = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).set('Idempotency-Key', crypto.randomUUID())
      .send({ org_type: 'buyer', legal_name: 'Escalation Attempt', verification_status: 'verified', is_cosmy_internal_unit: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_FIELD');
    expect(res.body.error.details.fields.sort()).toEqual(['is_cosmy_internal_unit', 'verification_status']);
    const op = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).set('Idempotency-Key', crypto.randomUUID())
      .send({ org_type: 'operator', legal_name: 'Fake Operator' });
    expect(op.status).toBe(400);
  });

  it('idempotency: same key + same body replays the response; same key + different body is 409', async () => {
    const s = await newUser(ctx, 'idem');
    const key = crypto.randomUUID();
    const body = { org_type: 'buyer', legal_name: 'Synthetic Biofuels Pvt Ltd', pan: syntheticPan() };
    const first = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).set('Idempotency-Key', key).send(body);
    const second = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).set('Idempotency-Key', key).send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(await ctx.owner.organizationMember.count({ where: { userId: s.userId } })).toBe(1);
    const third = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).set('Idempotency-Key', key).send({ ...body, legal_name: 'Other' });
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const missing = await http(ctx).post('/api/v1/orgs').set(auth(s.token)).send(body);
    expect(missing.status).toBe(400);
  });

  it('ORG-01: a second active org with the same PAN is rejected as a duplicate', async () => {
    const a = await newUser(ctx, 'pan1');
    const b = await newUser(ctx, 'pan2');
    const pan = syntheticPan();
    await createOrg(ctx, a, 'aggregator', { pan });
    const dup = await http(ctx).post('/api/v1/orgs').set(auth(b.token)).set('Idempotency-Key', crypto.randomUUID())
      .send({ org_type: 'buyer', legal_name: 'Duplicate Identity Co', pan });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_IDENTITY');
  });

  it('PAN exemption applies only to operator orgs or orgs marked internal — not a general bypass', async () => {
    // DB layer: two participant orgs can't share a PAN hash.
    const hash = crypto.randomBytes(32).toString('hex');
    await ctx.owner.organization.create({ data: { orgType: 'aggregator', legalName: 'X1', panHash: hash } });
    await expect(ctx.owner.organization.create({ data: { orgType: 'buyer', legalName: 'X2', panHash: hash } })).rejects.toThrow();

    // COSMY's operator org and its internal unit (COSMY Aggregation) legitimately share one PAN.
    const cosmyPan = syntheticPan();
    const cosmyHash = ctx.app.get(CryptoService).identifierHash('pan', cosmyPan);
    await ctx.owner.organization.create({ data: { orgType: 'operator', legalName: 'COSMY (operator)', panHash: cosmyHash } });
    await ctx.owner.organization.create({ data: { orgType: 'aggregator', legalName: 'COSMY Aggregation', panHash: cosmyHash, isCosmyInternalUnit: true } });

    // A participant can't reuse COSMY's PAN through the API (service-level duplicate check, TM-I2).
    const outsider = await newUser(ctx, 'outsider');
    const res = await http(ctx).post('/api/v1/orgs').set(auth(outsider.token)).set('Idempotency-Key', crypto.randomUUID())
      .send({ org_type: 'buyer', legal_name: 'Third party reusing COSMY PAN', pan: cosmyPan });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_IDENTITY');
  });

  it('permissions: org staff cannot manage the org (403); owner can', async () => {
    const owner = await newUser(ctx, 'own');
    const org = await createOrg(ctx, owner, 'aggregator');
    const staffEmail = await register(ctx);
    const inv = await http(ctx).post(`/api/v1/orgs/${org.id}/members`).set(auth(owner.token)).set('X-Org-Id', org.id)
      .send({ email: staffEmail, role: 'org_staff' });
    expect(inv.status).toBe(201);
    const staff = await login(ctx, staffEmail);
    const token = ctx.mail.lastTo(staffEmail, 'org_invitation')!.data.token;
    expect((await http(ctx).post('/api/v1/orgs/invitations/accept').set(auth(staff.token)).send({ token })).status).toBe(200);

    expect((await http(ctx).get(`/api/v1/orgs/${org.id}`).set(auth(staff.token)).set('X-Org-Id', org.id)).status).toBe(200);
    const patch = await http(ctx).patch(`/api/v1/orgs/${org.id}`).set(auth(staff.token)).set('X-Org-Id', org.id).send({ trade_name: 'X' });
    expect(patch.status).toBe(403);
    const ok = await http(ctx).patch(`/api/v1/orgs/${org.id}`).set(auth(owner.token)).set('X-Org-Id', org.id).send({ trade_name: 'Synthetic Traders' });
    expect(ok.status).toBe(200);
    expect(await ctx.owner.auditLog.count({ where: { action: 'org.updated', resourceId: org.id } })).toBe(1);
  });

  it('F-03: an invitation used after 7 days is rejected as expired; invitations are bound to one email', async () => {
    const owner = await newUser(ctx, 'own3');
    const org = await createOrg(ctx, owner, 'aggregator');
    const invitee = await register(ctx);
    await http(ctx).post(`/api/v1/orgs/${org.id}/members`).set(auth(owner.token)).set('X-Org-Id', org.id).send({ email: invitee, role: 'collection_agent' });
    const token = ctx.mail.lastTo(invitee, 'org_invitation')!.data.token;
    const stranger = await newUser(ctx, 'stranger');
    expect((await http(ctx).post('/api/v1/orgs/invitations/accept').set(auth(stranger.token)).send({ token })).status).toBe(400);

    await ctx.owner.organizationMember.updateMany({ where: { orgId: org.id, invitedEmail: invitee },
      data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    const s = await login(ctx, invitee);
    const res = await http(ctx).post('/api/v1/orgs/invitations/accept').set(auth(s.token)).send({ token });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVITATION_EXPIRED');
  });

  it('collection agents can only be invited into aggregator orgs', async () => {
    const owner = await newUser(ctx, 'gen');
    const org = await createOrg(ctx, owner, 'generator');
    const res = await http(ctx).post(`/api/v1/orgs/${org.id}/members`).set(auth(owner.token)).set('X-Org-Id', org.id)
      .send({ email: 'agent@example.test', role: 'collection_agent' });
    expect(res.status).toBe(422);
  });

  it('TM-I5: removing a member revokes their sessions immediately', async () => {
    const owner = await newUser(ctx, 'own5');
    const org = await createOrg(ctx, owner, 'buyer');
    const email = await register(ctx);
    await http(ctx).post(`/api/v1/orgs/${org.id}/members`).set(auth(owner.token)).set('X-Org-Id', org.id).send({ email, role: 'org_staff' });
    const member = await login(ctx, email);
    await http(ctx).post('/api/v1/orgs/invitations/accept').set(auth(member.token)).send({ token: ctx.mail.lastTo(email, 'org_invitation')!.data.token });
    const row = await ctx.owner.organizationMember.findFirstOrThrow({ where: { orgId: org.id, userId: member.userId } });
    expect((await http(ctx).delete(`/api/v1/orgs/${org.id}/members/${row.id}`).set(auth(owner.token)).set('X-Org-Id', org.id)).status).toBe(200);
    expect((await http(ctx).get('/api/v1/me').set(auth(member.token))).status).toBe(401);
    // the owner can't be removed
    const ownerRow = await ctx.owner.organizationMember.findFirstOrThrow({ where: { orgId: org.id, userId: owner.userId } });
    expect((await http(ctx).delete(`/api/v1/orgs/${org.id}/members/${ownerRow.id}`).set(auth(owner.token)).set('X-Org-Id', org.id)).status).toBe(422);
  });

  it('sites: generator-only, archived not deleted, audited', async () => {
    const s = await newUser(ctx, 'site');
    const gen = await createOrg(ctx, s, 'generator');
    const created = await http(ctx).post(`/api/v1/orgs/${gen.id}/sites`).set(auth(s.token)).set('X-Org-Id', gen.id)
      .send({ name: 'Hotel Kitchen 1', address: 'Station Road, Aurangabad', pincode: '431005', est_kg_per_week: '42.500', frying_oil_per_day_band: '>50' });
    expect(created.status).toBe(201);
    expect(created.body.est_kg_per_week).toBe('42.500');
    const archived = await http(ctx).delete(`/api/v1/orgs/${gen.id}/sites/${created.body.id}`).set(auth(s.token)).set('X-Org-Id', gen.id);
    expect(archived.status).toBe(200);
    expect(await ctx.owner.site.count({ where: { id: created.body.id } })).toBe(1);
    expect((await http(ctx).get(`/api/v1/orgs/${gen.id}/sites`).set(auth(s.token)).set('X-Org-Id', gen.id)).body).toEqual([]);

    const s2 = await newUser(ctx, 'site2');
    const agg = await createOrg(ctx, s2, 'aggregator');
    const bad = await http(ctx).post(`/api/v1/orgs/${agg.id}/sites`).set(auth(s2.token)).set('X-Org-Id', agg.id)
      .send({ name: 'Depot', address: 'Waluj MIDC', pincode: '431136' });
    expect(bad.status).toBe(422);
  });

  it('legal fields are locked once the org is no longer a draft (§13.3)', async () => {
    const s = await newUser(ctx, 'legal');
    const org = await createOrg(ctx, s, 'buyer', { gstin_exemption_reason: 'Turnover below GST threshold (synthetic)' });
    await ctx.owner.organization.update({ where: { id: org.id }, data: { verificationStatus: 'verified' } });
    const res = await http(ctx).patch(`/api/v1/orgs/${org.id}`).set(auth(s.token)).set('X-Org-Id', org.id).send({ legal_name: 'Renamed' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('LEGAL_FIELDS_LOCKED');
  });
});
