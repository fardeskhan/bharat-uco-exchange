import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FoundingCertificateJob } from '../src/modules/aggregator-onboarding/onboarding.controllers';
import { bearer, createOrg, http, newStaff, newUser, reauth, Session, startApp, StaffSession, TestCtx } from './helpers';
import { approveAction, verifiedOrg } from './helpers-m1';

let ctx: TestCtx;
let comp: StaffSession;
let sa: StaffSession;
let ir: StaffSession;

beforeAll(async () => {
  ctx = await startApp();
  comp = await newStaff(ctx, ['compliance'], 'comp');
  sa = await newStaff(ctx, ['super_admin'], 'sa');
  ir = await newStaff(ctx, ['independent_reviewer'], 'ir');
});
afterAll(async () => { await ctx.close(); });

const appBody = { service_pincodes: ['431001', '431005'], storage_summary: 'Covered godown, 5,000 kg capacity (synthetic)',
  vehicles: [{ registration_no: 'MH20XX0001', capacity_kg: 1500 }], declaration_version: 'decl-pilot-1' };

async function draft(s: Session, orgId: string) {
  return http(ctx).post('/api/v1/aggregator-applications').set(bearer(s)).set('X-Org-Id', orgId).set('Idempotency-Key', crypto.randomUUID()).send(appBody);
}
const submit = (s: Session, orgId: string, id: string) =>
  http(ctx).post(`/api/v1/aggregator-applications/${id}/submit`).set(bearer(s)).set('X-Org-Id', orgId);

async function foundingException(orgId: string) {
  const p = await http(ctx).post(`/api/v1/admin/aggregators/${orgId}/exception`).set(bearer(comp)).send({ reason: 'Named founding partner (synthetic)' });
  if (p.status !== 202) return p;
  return approveAction(ctx, sa, p.body.id);
}

/** Verified aggregator with an approved founding exception and an approved capability. */
async function approvedAggregator(): Promise<{ owner: Session; orgId: string; appId: string }> {
  const owner = await newUser(ctx, 'agg');
  const org = await verifiedOrg(ctx, owner, comp, 'aggregator');
  const ex = await foundingException(org.id);
  if (ex.status !== 200) throw new Error(`exception ${ex.status} ${JSON.stringify(ex.body)}`);
  const d = await draft(owner, org.id);
  await submit(owner, org.id, d.body.id);
  await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/claim`).set(bearer(comp));
  const rec = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/recommend-approve`).set(bearer(comp)).send({ reason: 'All checks complete (synthetic)' });
  const ok = await approveAction(ctx, sa, rec.body.id);
  if (ok.status !== 200) throw new Error(`approve ${ok.status} ${JSON.stringify(ok.body)}`);
  return { owner, orgId: org.id, appId: d.body.id };
}

describe('Aggregator onboarding (v3.2 §8.3, §11.3, B13; Release A founding path)', () => {
  it('APP-01: an unverified org cannot submit (422 ORG_NOT_VERIFIED)', async () => {
    const s = await newUser(ctx, 'unv');
    const org = await createOrg(ctx, s, 'aggregator');
    const d = await draft(s, org.id);
    expect(d.status).toBe(201);
    const r = await submit(s, org.id, d.body.id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('ORG_NOT_VERIFIED');
  });

  it('A-06 (Release A form): without a certificate or an approved founding exception → 422 CERTIFICATE_REQUIRED', async () => {
    const s = await newUser(ctx, 'nocert');
    const org = await verifiedOrg(ctx, s, comp, 'aggregator');
    const d = await draft(s, org.id);
    const r = await submit(s, org.id, d.body.id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CERTIFICATE_REQUIRED');
  });

  it('full path: founding exception → submit (capability applicant) → review → checker returns → re-recommend → approve (capability approved via grant)', async () => {
    const s = await newUser(ctx, 'full');
    const org = await verifiedOrg(ctx, s, comp, 'aggregator');
    expect((await foundingException(org.id)).status).toBe(200);
    const d = await draft(s, org.id);
    const sub = await submit(s, org.id, d.body.id);
    expect(sub.status).toBe(200);
    expect(sub.body.status).toBe('submitted');
    expect((await ctx.owner.aggregator.findUniqueOrThrow({ where: { orgId: org.id } })).capabilityStatus).toBe('applicant');

    expect((await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/claim`).set(bearer(comp))).body.status).toBe('under_review');
    await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/request-info`).set(bearer(comp)).send({ note: 'Send the scale stamping certificate' });
    expect((await http(ctx).post(`/api/v1/aggregator-applications/${d.body.id}/respond`).set(bearer(s)).set('X-Org-Id', org.id).send({ note: 'Uploaded the stamping certificate' })).body.status).toBe('under_review');

    const rec1 = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/recommend-approve`).set(bearer(comp)).send({ reason: 'Ready for approval (synthetic)' });
    expect(rec1.status).toBe(202);
    // F-10: the maker cannot also be the checker.
    expect((await approveAction(ctx, comp, rec1.body.id)).status).toBe(403);
    const back = await http(ctx).post(`/api/v1/admin/actions/${rec1.body.id}/reject`).set(bearer(ir))
      .send({ reason: 'Check the vehicle list again', ...(await reauth(ir)) });
    expect(back.status).toBe(200);
    expect((await ctx.owner.aggregatorApplication.findUniqueOrThrow({ where: { id: d.body.id } })).status).toBe('under_review');

    const rec2 = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/recommend-approve`).set(bearer(comp)).send({ reason: 'Vehicle list confirmed (synthetic)' });
    // F-11: an eligible checker approves → capability approved.
    expect((await approveAction(ctx, sa, rec2.body.id)).status).toBe(200);
    const agg = await ctx.owner.aggregator.findUniqueOrThrow({ where: { orgId: org.id } });
    expect(agg.capabilityStatus).toBe('approved');
    expect(agg.approvedApplicationId).toBe(d.body.id);
    const grant = await ctx.owner.orgCapabilityGrant.findFirstOrThrow({ where: { orgId: org.id, action: 'approve' } });
    expect(grant).toMatchObject({ makerId: comp.userId, checkerId: sa.userId, adminActionId: rec2.body.id, applicationId: d.body.id });
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM org_capability_grants WHERE id = '${grant.id}'`)).rejects.toThrow(/permission denied/i);
  });

  it('B13: at most two founding partners; COSMY Aggregation (internal unit) does not count', async () => {
    let refused: { status: number; body: { error: { code: string } } } | null = null;
    for (let i = 0; i < 4 && !refused; i++) {
      const s = await newUser(ctx, `fp${i}`);
      const org = await verifiedOrg(ctx, s, comp, 'aggregator');
      const r = await http(ctx).post(`/api/v1/admin/aggregators/${org.id}/exception`).set(bearer(comp)).send({ reason: 'Founding partner (synthetic)' });
      if (r.status === 422) refused = r;
      else expect((await approveAction(ctx, sa, r.body.id)).status).toBe(200);
    }
    expect(refused?.body.error.code).toBe('FOUNDING_LIMIT_REACHED');
    expect(await ctx.owner.aggregator.count({ where: { exceptionType: 'founding', org: { isCosmyInternalUnit: false } } })).toBe(2);

    const cs = await newUser(ctx, 'cosmy');
    const cosmy = await verifiedOrg(ctx, cs, comp, 'aggregator');
    await ctx.owner.organization.update({ where: { id: cosmy.id }, data: { isCosmyInternalUnit: true } });
    expect((await foundingException(cosmy.id)).status).toBe(200);
  });

  it('capability changes: restrict and reinstate are single-step; suspend, reinstate-from-suspended and revoke are maker-checker', async () => {
    // Free a founding slot for this test's aggregator by using COSMY-internal status (cap applies to partners only).
    const { orgId } = await approvedAggregatorInternal();
    const op = (name: string) => http(ctx).post(`/api/v1/admin/aggregators/${orgId}/${name}`).set(bearer(comp)).send({ reason: `Synthetic ${name}` });
    expect((await op('restrict')).body.capability_status).toBe('restricted');
    expect((await op('reinstate')).body.capability_status).toBe('approved');
    const sus = await op('suspend');
    expect(sus.status).toBe(202);
    expect((await approveAction(ctx, sa, sus.body.id)).body.result.capability_status).toBe('suspended');
    const rein = await op('reinstate');
    expect(rein.status).toBe(202);
    expect((await approveAction(ctx, sa, rein.body.id)).body.result.capability_status).toBe('approved');
    const rev = await op('revoke');
    expect((await approveAction(ctx, sa, rev.body.id)).body.result.capability_status).toBe('revoked');
    expect((await op('restrict')).status).toBe(409); // revoked is terminal
    const hist = await http(ctx).get(`/api/v1/admin/aggregators/${orgId}/capability`).set(bearer(comp));
    expect(hist.body.history.map((h: { action: string }) => h.action)).toEqual(['apply', 'approve', 'restrict', 'reinstate', 'suspend', 'reinstate', 'revoke']);
  });

  it('FND-02: after the founding deadline without a valid certificate the system restricts; reinstatement needs a certificate', async () => {
    const { orgId } = await approvedAggregatorInternal();
    await ctx.owner.aggregator.update({ where: { orgId }, data: { exceptionType: 'founding', certificateDueBy: new Date(Date.now() - 1000) } });
    expect(await ctx.app.get(FoundingCertificateJob).run(new Date())).toBeGreaterThan(0);
    expect((await ctx.owner.aggregator.findUniqueOrThrow({ where: { orgId } })).capabilityStatus).toBe('restricted');
    const g = await ctx.owner.orgCapabilityGrant.findFirstOrThrow({ where: { orgId, action: 'restrict' }, orderBy: { at: 'desc' } });
    expect(g).toMatchObject({ actor: 'system', reason: 'founding_certificate_missing', makerId: null });
    const r = await http(ctx).post(`/api/v1/admin/aggregators/${orgId}/reinstate`).set(bearer(comp)).send({ reason: 'Try reinstate' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('CERTIFICATE_REQUIRED');
  });

  it('RAP-01: a fraud rejection blocks reapplication until a maker-checker clearance; the cooldown still applies after', async () => {
    const s = await newUser(ctx, 'fraud');
    const org = await verifiedOrg(ctx, s, comp, 'aggregator');
    await ctx.owner.organization.update({ where: { id: org.id }, data: { isCosmyInternalUnit: true } }); // keep the B13 cap free for this test
    expect((await foundingException(org.id)).status).toBe(200);
    const d = await draft(s, org.id);
    await submit(s, org.id, d.body.id);
    await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/claim`).set(bearer(comp));
    const rej = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/reject`).set(bearer(comp)).send({ reason_code: 'fraud', note: 'Forged scale certificate (synthetic)' });
    expect(rej.body.reapply_blocked).toBe(true);

    const d2 = await draft(s, org.id);
    expect((await submit(s, org.id, d2.body.id)).body.error.code).toBe('REAPPLY_BLOCKED');
    const clear = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/clear-reapply-block`).set(bearer(comp)).send({ reason: 'Investigation closed (synthetic)' });
    expect((await approveAction(ctx, sa, clear.body.id)).status).toBe(200);
    expect((await submit(s, org.id, d2.body.id)).body.error.code).toBe('REAPPLY_COOLDOWN');
    await ctx.owner.aggregatorApplication.update({ where: { id: d.body.id }, data: { reapplyAfter: new Date(Date.now() - 1000) } });
    expect((await submit(s, org.id, d2.body.id)).body.status).toBe('submitted');
  });

  it('cross-tenant: another org cannot read or act on an application (404)', async () => {
    const s = await newUser(ctx, 'ct');
    const org = await createOrg(ctx, s, 'aggregator');
    const d = await draft(s, org.id);
    const other = await newUser(ctx, 'ct2');
    const otherOrg = await createOrg(ctx, other, 'aggregator');
    for (const header of [otherOrg.id, org.id]) {
      expect((await http(ctx).post(`/api/v1/aggregator-applications/${d.body.id}/withdraw`).set(bearer(other)).set('X-Org-Id', header)).status).toBe(404);
    }
    const list = await http(ctx).get('/api/v1/aggregator-applications').set(bearer(other)).set('X-Org-Id', otherOrg.id);
    expect(list.body).toEqual([]);
  });
});

/** Like approvedAggregator(), but marks the org as a COSMY internal unit first so the B13 cap doesn't interfere. */
async function approvedAggregatorInternal() {
  const owner = await newUser(ctx, 'aggi');
  const org = await verifiedOrg(ctx, owner, comp, 'aggregator');
  await ctx.owner.organization.update({ where: { id: org.id }, data: { isCosmyInternalUnit: true } });
  expect((await foundingException(org.id)).status).toBe(200);
  const d = await draft(owner, org.id);
  await submit(owner, org.id, d.body.id);
  await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/claim`).set(bearer(comp));
  const rec = await http(ctx).post(`/api/v1/admin/aggregator-applications/${d.body.id}/recommend-approve`).set(bearer(comp)).send({ reason: 'Ready (synthetic)' });
  expect((await approveAction(ctx, sa, rec.body.id)).status).toBe(200);
  return { owner, orgId: org.id, appId: d.body.id };
}
void approvedAggregator;
