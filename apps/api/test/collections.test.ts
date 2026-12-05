import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CollectionsService } from '../src/modules/collections/collections.service';
import { SettlementsService } from '../src/modules/settlements/settlements.service';
import { bearer, createOrg, http, newStaff, newUser, Session, StaffSession, startApp, TestCtx } from './helpers';
import { verifiedOrg } from './helpers-m1';

// M2 Collections (v3.2 §4.1, §10.1–§10.4, §11.10, §11.14, §13.6, §13.9). All data is synthetic.
// Fixture shortcuts (owner client, test setup only): aggregator capability = approved (the approval path itself is
// covered by onboarding.test.ts), site → assigned aggregator, and collection-agent membership.

const ROLE_AGENT = '0195f000-0000-7000-8000-000000000104';
const API = '/api/v1';

let ctx: TestCtx;
let compliance: StaffSession;
let genOwner: Session;
let aggOwner: Session;
let agent: Session;
let gen: { id: string };
let agg: { id: string };
let site: { id: string };
let otherGenOwner: Session;
let otherGen: { id: string };

function as(s: Session, orgId: string) {
  return { ...bearer(s), 'X-Org-Id': orgId };
}
function idem() {
  return { 'Idempotency-Key': crypto.randomUUID() };
}

async function evidenceFile(s: Session, orgId: string): Promise<string> {
  const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(120)]);
  const u = await http(ctx).post(`${API}/files/upload-url`).set(as(s, orgId)).send({ purpose: 'evidence', mime: 'image/png', size_bytes: body.length });
  if (u.status !== 201) throw new Error(`upload-url ${u.status} ${JSON.stringify(u.body)}`);
  const put = await fetch(u.body.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(body) });
  if (!put.ok) throw new Error(`put ${put.status}`);
  const c = await http(ctx).post(`${API}/files/${u.body.file_id}/complete`).set(as(s, orgId));
  if (c.status !== 200) throw new Error(`complete ${c.status}`);
  return u.body.file_id;
}

async function newRequest(estQty = '50', unit: 'kg' | 'l' = 'kg', siteId = site.id) {
  const r = await http(ctx).post(`${API}/collections`).set(as(genOwner, gen.id)).set(idem())
    .send({ site_id: siteId, est_qty: estQty, unit, uco_type: 'used_cooking_oil', preferred_date: '2026-11-20', window: '10:00-12:00' });
  if (r.status !== 201) throw new Error(`create ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { id: string; status: string; aggregator_org_id: string | null; est_qty_kg: string };
}

const slot = () => ({ slot_start: '2026-11-20T10:00:00+05:30', slot_end: '2026-11-20T12:00:00+05:30', agent_user_id: agent.userId });

/** requested → accepted → scheduled → in_progress. */
async function toInProgress(id: string) {
  expect((await http(ctx).post(`${API}/collections/${id}/accept`).set(as(aggOwner, agg.id))).status).toBe(200);
  expect((await http(ctx).post(`${API}/collections/${id}/schedule`).set(as(aggOwner, agg.id)).send(slot())).status).toBe(200);
  expect((await http(ctx).post(`${API}/collections/${id}/start`).set(as(agent, agg.id))).status).toBe(200);
}

function recordBody(evidenceId: string, extra: Record<string, unknown> = {}) {
  return { qty: '48.500', unit: 'kg', measurement_method: 'platform_scale', scale_ref: 'SCALE-SYN-1', quality: { water: 'none' },
    lat: '19.876200', lng: '75.343300', gps_accuracy_m: 12, evidence: [{ file_id: evidenceId, kind: 'scale_photo' }], ...extra };
}

async function submit(id: string, body: Record<string, unknown>, key = crypto.randomUUID()) {
  return http(ctx).post(`${API}/collections/${id}/records`).set(as(agent, agg.id)).set('Idempotency-Key', key).send(body);
}

/** A request taken to `collected` with an aggregator-reviewed record. */
async function collected(estQty = '50') {
  const r = await newRequest(estQty);
  await toInProgress(r.id);
  const rec = await submit(r.id, recordBody(await evidenceFile(agent, agg.id)));
  expect(rec.status).toBe(201);
  expect((await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/aggregator-confirm`).set(as(aggOwner, agg.id))).status).toBe(200);
  return { id: r.id, rid: rec.body.id as string };
}

async function confirmed() {
  const c = await collected();
  const res = await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/confirm`).set(as(genOwner, gen.id));
  expect(res.status).toBe(200);
  return c;
}

beforeAll(async () => {
  ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000' });
  compliance = await newStaff(ctx, ['compliance'], 'm2comp');
  genOwner = await newUser(ctx, 'm2gen');
  aggOwner = await newUser(ctx, 'm2agg');
  agent = await newUser(ctx, 'm2agent');
  otherGenOwner = await newUser(ctx, 'm2gen2');
  gen = await verifiedOrg(ctx, genOwner, compliance, 'generator');
  agg = await verifiedOrg(ctx, aggOwner, compliance, 'aggregator');
  otherGen = await verifiedOrg(ctx, otherGenOwner, compliance, 'generator');
  await ctx.owner.aggregator.upsert({ where: { orgId: agg.id }, update: { capabilityStatus: 'approved', approvedAt: new Date(), fssaiRecognitionRef: 'SYN-FSSAI-RUCO-1' },
    create: { orgId: agg.id, capabilityStatus: 'approved', approvedAt: new Date(), fssaiRecognitionRef: 'SYN-FSSAI-RUCO-1' } });
  await ctx.owner.organizationMember.create({ data: { orgId: agg.id, userId: agent.userId, roleId: ROLE_AGENT, status: 'active', joinedAt: new Date() } });
  const s = await http(ctx).post(`${API}/orgs/${gen.id}/sites`).set(as(genOwner, gen.id))
    .send({ name: 'Synthetic Kitchen 1', address: '1 Synthetic Road, Test Nagar', pincode: '431001', lat: '19.876165', lng: '75.343314' });
  expect(s.status).toBe(201);
  site = s.body;
  await ctx.owner.site.update({ where: { id: site.id }, data: { assignedAggregatorOrgId: agg.id } });
}, 240000);
afterAll(async () => { await ctx.close(); });

describe('M2 collection requests and routing', () => {
  it('F-02: an unverified generator cannot request a collection (422 ORG_NOT_VERIFIED)', async () => {
    const u = await newUser(ctx, 'm2unv');
    const o = await createOrg(ctx, u, 'generator');
    const res = await http(ctx).post(`${API}/collections`).set(as(u, o.id)).set(idem())
      .send({ site_id: crypto.randomUUID(), est_qty: '10', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ORG_NOT_VERIFIED');
  });

  it('only generator organizations request collections; an Idempotency-Key is required', async () => {
    const a = await http(ctx).post(`${API}/collections`).set(as(aggOwner, agg.id)).set(idem())
      .send({ site_id: site.id, est_qty: '10', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
    expect(a.body.error.code).toBe('ORG_TYPE_MISMATCH');
    const b = await http(ctx).post(`${API}/collections`).set(as(genOwner, gen.id))
      .send({ site_id: site.id, est_qty: '10', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
    expect(b.status).toBe(400);
    expect(b.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('another org\'s site is not found; quantity above P-11 is rejected; litres convert with the stamped density', async () => {
    const s2 = await http(ctx).post(`${API}/orgs/${otherGen.id}/sites`).set(as(otherGenOwner, otherGen.id))
      .send({ name: 'Other Kitchen', address: '2 Synthetic Road, Test Nagar', pincode: '431001' });
    const foreign = await http(ctx).post(`${API}/collections`).set(as(genOwner, gen.id)).set(idem())
      .send({ site_id: s2.body.id, est_qty: '10', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
    expect(foreign.status).toBe(404);
    const big = await http(ctx).post(`${API}/collections`).set(as(genOwner, gen.id)).set(idem())
      .send({ site_id: site.id, est_qty: '99999', unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
    expect(big.status).toBe(422);
    expect(big.body.error.code).toBe('QUANTITY_OUT_OF_RANGE');
    const litres = await newRequest('100', 'l');
    expect(litres.est_qty_kg).toBe('92.000'); // 100 L × 0.920 (P-12 v1)
    const row = await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: litres.id } });
    expect(row.densityKgPerL?.toFixed(3)).toBe('0.920');
  });

  it('routes to the site\'s approved aggregator, else to the COSMY dispatch queue', async () => {
    const routed = await newRequest();
    expect(routed.aggregator_org_id).toBe(agg.id);
    const s2 = await http(ctx).post(`${API}/orgs/${gen.id}/sites`).set(as(genOwner, gen.id))
      .send({ name: 'Unassigned Kitchen', address: '3 Synthetic Road, Test Nagar', pincode: '431001' });
    const queued = await newRequest('20', 'kg', s2.body.id);
    expect(queued.aggregator_org_id).toBeNull();
    const routes = await ctx.owner.collectionRequestRoute.findMany({ where: { requestId: queued.id } });
    expect(routes.map((r) => r.action)).toEqual(['queued']);
  });

  it('C-03: the aggregator declines → still requested with a new route row; COSMY reroutes only to an eligible aggregator', async () => {
    const r = await newRequest();
    const d = await http(ctx).post(`${API}/collections/${r.id}/decline`).set(as(aggOwner, agg.id)).send({ reason: 'No vehicle that day' });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe('requested');
    expect(d.body.aggregator_org_id).toBeNull();
    // A declined request is no longer the aggregator's: it can't accept it now.
    expect((await http(ctx).post(`${API}/collections/${r.id}/accept`).set(as(aggOwner, agg.id))).status).toBe(404);

    const unapprovedOwner = await newUser(ctx, 'm2agg2');
    const unapproved = await verifiedOrg(ctx, unapprovedOwner, compliance, 'aggregator'); // capability: none
    const ops = await newStaff(ctx, ['compliance'], 'm2ops');
    const bad = await http(ctx).post(`${API}/admin/collections/${r.id}/route`).set(bearer(ops))
      .send({ aggregator_org_id: unapproved.id, reason: 'Nearest partner' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('AGGREGATOR_NOT_ELIGIBLE');
    const ok = await http(ctx).post(`${API}/admin/collections/${r.id}/route`).set(bearer(ops)).send({ aggregator_org_id: agg.id, reason: 'Reassigned partner' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('requested');
    const routes = await ctx.owner.collectionRequestRoute.findMany({ where: { requestId: r.id }, orderBy: { at: 'asc' } });
    expect(routes.map((x) => x.action)).toEqual(['routed', 'declined', 'routed']);
    // A participant can't use the admin route.
    expect((await http(ctx).post(`${API}/admin/collections/${r.id}/route`).set(bearer(genOwner)).send({ aggregator_org_id: agg.id, reason: 'x x x x x' })).status).toBe(403);
  });

  it('SPEC-24: an aggregator whose capability is not approved cannot operate a routed collection', async () => {
    const r = await newRequest();
    await ctx.owner.aggregator.update({ where: { orgId: agg.id }, data: { capabilityStatus: 'restricted' } });
    try {
      const a = await http(ctx).post(`${API}/collections/${r.id}/accept`).set(as(aggOwner, agg.id));
      expect(a.status).toBe(422);
      expect(a.body.error.code).toBe('CAPABILITY_NOT_APPROVED');
    } finally {
      await ctx.owner.aggregator.update({ where: { orgId: agg.id }, data: { capabilityStatus: 'approved' } });
    }
  });
});

describe('M2 execution, records and confirmation', () => {
  it('scheduling needs an active collection agent of the aggregator; only the assigned agent starts', async () => {
    const r = await newRequest();
    await http(ctx).post(`${API}/collections/${r.id}/accept`).set(as(aggOwner, agg.id));
    const notAgent = await http(ctx).post(`${API}/collections/${r.id}/schedule`).set(as(aggOwner, agg.id)).send({ ...slot(), agent_user_id: aggOwner.userId });
    expect(notAgent.body.error.code).toBe('AGENT_NOT_ELIGIBLE');
    const badSlot = await http(ctx).post(`${API}/collections/${r.id}/schedule`).set(as(aggOwner, agg.id))
      .send({ ...slot(), slot_end: '2026-11-20T09:00:00+05:30' });
    expect(badSlot.body.error.code).toBe('INVALID_SLOT');
    expect((await http(ctx).post(`${API}/collections/${r.id}/schedule`).set(as(aggOwner, agg.id)).send(slot())).status).toBe(200);
    // The agent role has no collection:manage; the generator can't start.
    expect((await http(ctx).post(`${API}/collections/${r.id}/schedule`).set(as(agent, agg.id)).send(slot())).status).toBe(403);
    expect((await http(ctx).post(`${API}/collections/${r.id}/start`).set(as(aggOwner, agg.id))).status).toBe(403);
    expect((await http(ctx).post(`${API}/collections/${r.id}/start`).set(as(genOwner, gen.id))).status).toBe(404);
    // Reassign keeps one active assignment.
    expect((await http(ctx).post(`${API}/collections/${r.id}/reassign`).set(as(aggOwner, agg.id)).send(slot())).status).toBe(200);
    const assignments = await ctx.owner.collectionAssignment.findMany({ where: { requestId: r.id } });
    expect(assignments.filter((a) => a.status === 'active')).toHaveLength(1);
    expect(assignments.filter((a) => a.status === 'reassigned')).toHaveLength(1);
    expect((await http(ctx).post(`${API}/collections/${r.id}/start`).set(as(agent, agg.id))).status).toBe(200);
  });

  it('a record needs a verified scale photo of the aggregator org; kg > 0; measured density needs evidence', async () => {
    const r = await newRequest();
    await toInProgress(r.id);
    const photo = await evidenceFile(agent, agg.id);
    const noPhoto = await submit(r.id, recordBody(photo, { evidence: [{ file_id: photo, kind: 'container' }] }));
    expect(noPhoto.body.error.code).toBe('SCALE_PHOTO_REQUIRED');
    const genFile = await evidenceFile(genOwner, gen.id);
    expect((await submit(r.id, recordBody(genFile))).status).toBe(404); // another org's file
    expect((await submit(r.id, recordBody(photo, { qty: '0' }))).body.error.code).toBe('QUANTITY_OUT_OF_RANGE');
    const measured = await submit(r.id, recordBody(photo, { unit: 'l', qty: '50', density_source: 'measured', density: '0.910' }));
    expect(measured.body.error.code).toBe('DENSITY_EVIDENCE_REQUIRED');
    const extra = await submit(r.id, recordBody(photo, { unknown_field: 1 }));
    expect(extra.body.error.code).toBe('UNKNOWN_FIELD');
    const ok = await submit(r.id, recordBody(photo, { unit: 'l', qty: '50' }));
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ qty_kg: '46.000', qty_l: '50.000', density: '0.920', density_source: 'default_setting', status: 'pending_confirmation' });
  });

  it('F-12 / O-01 / TM-C4: a retried submission with the same key gives one record and the same response', async () => {
    const r = await newRequest();
    await toInProgress(r.id);
    const body = recordBody(await evidenceFile(agent, agg.id));
    const key = crypto.randomUUID();
    const first = await submit(r.id, body, key);
    const again = await submit(r.id, body, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect(await ctx.owner.collectionRecord.count({ where: { requestId: r.id } })).toBe(1);
    // Same key, different body → 409; a new key cannot create a second original record either.
    expect((await submit(r.id, { ...body, qty: '10' }, key)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await submit(r.id, body)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    // Concurrent double tap with distinct keys: exactly one record.
    const r2 = await newRequest();
    await toInProgress(r2.id);
    const b2 = recordBody(await evidenceFile(agent, agg.id));
    const both = await Promise.all([submit(r2.id, b2), submit(r2.id, b2)]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await ctx.owner.collectionRecord.count({ where: { requestId: r2.id } })).toBe(1);
    // DB guard: one original record per assignment, whatever the code path.
    const rec = await ctx.owner.collectionRecord.findFirstOrThrow({ where: { requestId: r2.id } });
    await expect(ctx.owner.collectionRecord.create({ data: { assignmentId: rec.assignmentId, requestId: r2.id, qtyKg: rec.qtyKg,
      measurementMethod: 'platform_scale', agentUserId: rec.agentUserId, submittedBy: rec.submittedBy } })).rejects.toThrow();
  });

  it('F-13: the generator confirms only after the aggregator review; never automatic; B25 window starts at confirmation', async () => {
    const r = await newRequest();
    await toInProgress(r.id);
    const rec = await submit(r.id, recordBody(await evidenceFile(agent, agg.id)));
    const early = await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/confirm`).set(as(genOwner, gen.id));
    expect(early.body.error.code).toBe('AGGREGATOR_REVIEW_REQUIRED');
    // The agent can't do the aggregator review; the aggregator can't confirm for the generator.
    expect((await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/aggregator-confirm`).set(as(agent, agg.id))).status).toBe(403);
    expect((await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/aggregator-confirm`).set(as(aggOwner, agg.id))).status).toBe(200);
    expect((await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/confirm`).set(as(aggOwner, agg.id))).status).toBe(404);
    const before = Date.now();
    const ok = await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/confirm`).set(as(genOwner, gen.id));
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('confirmed');
    expect(ok.body.record.status).toBe('confirmed');
    const days = (new Date(ok.body.claim_window_ends_at).getTime() - new Date(ok.body.confirmed_at).getTime()) / 86400_000;
    expect(days).toBe(7); // B25 v1
    expect(new Date(ok.body.confirmed_at).getTime()).toBeGreaterThanOrEqual(before - 1000);
    const again = await http(ctx).post(`${API}/collections/${r.id}/records/${rec.body.id}/confirm`).set(as(genOwner, gen.id));
    expect(again.status).toBe(409);
  });

  it('§10.4 ordinary supersede keeps the original record; COL-01: no ordinary supersede after confirmation', async () => {
    const c = await collected();
    const photo = await evidenceFile(aggOwner, agg.id);
    const sup = (rid: string, s: Session = aggOwner) => http(ctx).post(`${API}/collections/${c.id}/records/${rid}/supersede`).set(as(s, agg.id)).set(idem())
      .send({ ...recordBody(photo, { qty: '47.250' }), reason: 'Scale tare was not subtracted' });
    expect((await sup(c.rid, agent)).status).toBe(403); // agents have no collection:manage
    const s1 = await sup(c.rid);
    expect(s1.status).toBe(201);
    expect(s1.body).toMatchObject({ supersedes_id: c.rid, correction_kind: 'ordinary', qty_kg: '47.250', status: 'pending_confirmation' });
    const original = await ctx.owner.collectionRecord.findUniqueOrThrow({ where: { id: c.rid } });
    expect(original.qtyKg.toFixed(3)).toBe('48.500'); // preserved, append-only
    const detail = await http(ctx).get(`${API}/collections/${c.id}`).set(as(genOwner, gen.id));
    expect(detail.body.records.map((x: { status: string }) => x.status)).toEqual(['superseded', 'pending_confirmation']);
    expect((await sup(c.rid)).status).toBe(409); // the superseded record can't be corrected again
    // Confirming the superseded record is refused; the current one needs its own aggregator review.
    expect((await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/confirm`).set(as(genOwner, gen.id))).status).toBe(409);
    await http(ctx).post(`${API}/collections/${c.id}/records/${s1.body.id}/aggregator-confirm`).set(as(aggOwner, agg.id));
    expect((await http(ctx).post(`${API}/collections/${c.id}/records/${s1.body.id}/confirm`).set(as(genOwner, gen.id))).status).toBe(200);
    const col01 = await sup(s1.body.id);
    expect(col01.status).toBe(409);
    const audit = await ctx.owner.auditLog.findFirst({ where: { action: 'collection.record_superseded', resourceId: s1.body.id } });
    expect(audit?.reason).toBe('Scale tare was not subtracted');
  });

  it('agents see only their assigned jobs with minimal details; the generator never sees the agent assignment', async () => {
    const c = await collected();
    const asAgent = await http(ctx).get(`${API}/collections/${c.id}`).set(as(agent, agg.id));
    expect(asAgent.status).toBe(200);
    expect(asAgent.body.est_qty).toBeUndefined();
    expect(asAgent.body.generator_org_id).toBeUndefined();
    const asGen = await http(ctx).get(`${API}/collections/${c.id}`).set(as(genOwner, gen.id));
    expect(asGen.body.assignment).toBeNull();
    const unassigned = await newRequest();
    expect((await http(ctx).get(`${API}/collections/${unassigned.id}`).set(as(agent, agg.id))).status).toBe(404);
    const list = await http(ctx).get(`${API}/collections`).set(as(agent, agg.id));
    expect(list.body.map((x: { id: string }) => x.id)).not.toContain(unassigned.id);
  });

  it('cancel and no-show follow §11.10; L-01: invalid transitions → 409 with a transition_rejected audit', async () => {
    const r = await newRequest();
    const start = await http(ctx).post(`${API}/collections/${r.id}/start`).set(as(agent, agg.id));
    expect(start.status).toBe(403); // no assignment yet
    const cancel = await http(ctx).post(`${API}/collections/${r.id}/cancel`).set(as(genOwner, gen.id)).send({ reason: 'Kitchen closed for renovation' });
    expect(cancel.body.status).toBe('cancelled');
    const accept = await http(ctx).post(`${API}/collections/${r.id}/accept`).set(as(aggOwner, agg.id));
    expect(accept.status).toBe(409);
    expect(accept.body.error.code).toBe('INVALID_STATE_TRANSITION');
    expect(await ctx.owner.auditLog.count({ where: { action: 'collection.transition_rejected', resourceId: r.id } })).toBe(1);

    const r2 = await newRequest();
    await toInProgress(r2.id);
    const ns = await http(ctx).post(`${API}/collections/${r2.id}/no-show`).set(as(agent, agg.id)).send({ note: 'Site locked, nobody answered' });
    expect(ns.body.status).toBe('no_show');
    expect((await http(ctx).post(`${API}/collections/${r2.id}/cancel`).set(as(genOwner, gen.id)).send({ reason: 'too late now' })).status).toBe(409);
    expect((await http(ctx).post(`${API}/collections/${r2.id}/schedule`).set(as(aggOwner, agg.id)).send(slot())).body.status).toBe('scheduled');
  });

  it('L-02 and append-only: invalid status values and record updates are refused by the database', async () => {
    const c = await collected();
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE collection_requests SET status = 'bogus' WHERE id = '${c.id}'`)).rejects.toThrow();
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE collection_records SET qty_kg = 1 WHERE id = '${c.rid}'`)).rejects.toThrow();
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM collection_confirmations WHERE record_id = '${c.rid}'`)).rejects.toThrow();  });
});

describe('M2 fraud signals (flags only, never automatic rejection)', () => {
  it('estimate variance, GPS distance, GPS accuracy and a reused photo raise flags while the record is accepted', async () => {
    const r = await newRequest('20');
    await toInProgress(r.id);
    const photo = await evidenceFile(agent, agg.id);
    const rec = await submit(r.id, recordBody(photo, { qty: '60', lat: '19.990000', lng: '75.343300', gps_accuracy_m: 450 }));
    expect(rec.status).toBe(201);
    expect(rec.body.anomaly_flags).toEqual(expect.arrayContaining(['collection_estimate_variance', 'collection_gps_distance', 'collection_gps_accuracy']));
    const flags = await ctx.owner.fraudFlag.findMany({ where: { resourceId: rec.body.id } });
    expect(flags.map((f) => f.ruleCode).sort()).toEqual(expect.arrayContaining(['collection_estimate_variance', 'collection_gps_accuracy', 'collection_gps_distance']));
    expect(flags.every((f) => f.status === 'open')).toBe(true);

    // TM-C2: the same photo on another collection → high-severity flag, still accepted.
    const r2 = await newRequest('50');
    await toInProgress(r2.id);
    const reuse = await submit(r2.id, recordBody(photo));
    expect(reuse.status).toBe(201);
    const dup = await ctx.owner.fraudFlag.findFirst({ where: { resourceId: reuse.body.id, ruleCode: 'collection_duplicate_evidence' } });
    expect(dup?.severity).toBe('high');
    // A flag never changes the collection's status.
    expect((await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: r2.id } })).status).toBe('collected');
  });
});

describe('M2 disputes (opened only; resolution is M6)', () => {
  it('the generator reports a problem on a collected record → disputed, open dispute with SLA dates', async () => {
    const c = await collected();
    expect((await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/dispute`).set(as(aggOwner, agg.id))
      .send({ description: 'Aggregator cannot dispute before confirmation' })).status).toBe(403);
    const d = await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/dispute`).set(as(genOwner, gen.id))
      .send({ description: 'We handed over about 30 kg, not 48.5 kg' });
    expect(d.status).toBe(201);
    expect(d.body.status).toBe('disputed');
    const dispute = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: d.body.dispute_id } });
    expect(dispute).toMatchObject({ status: 'open', category: 'collection_quantity', subjectType: 'collection', subjectId: c.id, raisedByOrgId: gen.id });
    expect(dispute.slaDueAt.getTime()).toBeGreaterThan(Date.now());
    expect(dispute.outcome).toBeNull(); // nothing decided automatically
    const row = await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.statusBeforeDispute).toBe('collected');
    // Confirming a disputed record is impossible.
    expect((await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/confirm`).set(as(genOwner, gen.id))).status).toBe(409);
  });

  it('COL-03: a confirmed record can be disputed within B25 by either side; after it → 422 CLAIM_WINDOW_CLOSED', async () => {
    const c = await confirmed();
    const within = await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/dispute`).set(as(aggOwner, agg.id))
      .send({ description: 'Our driver logged 44 kg at the depot' });
    expect(within.status).toBe(201);
    expect(within.body.status).toBe('disputed');
    expect((await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: c.id } })).statusBeforeDispute).toBe('confirmed');

    const late = await confirmed();
    await ctx.owner.collectionRequest.update({ where: { id: late.id }, data: { claimWindowEndsAt: new Date(Date.now() - 1000) } });
    const after = await http(ctx).post(`${API}/collections/${late.id}/records/${late.rid}/dispute`).set(as(genOwner, gen.id))
      .send({ description: 'Found a discrepancy in our register' });
    expect(after.status).toBe(422);
    expect(after.body.error.code).toBe('CLAIM_WINDOW_CLOSED');
  });
});

describe('M2 background jobs', () => {
  it('C-01: a silent generator gets the overdue flag and a reminder; the request stays collected (no auto-confirm)', async () => {
    const c = await collected();
    const svc = ctx.app.get(CollectionsService);
    const n = await svc.runConfirmationReminders(new Date(Date.now() + 49 * 3600_000));
    expect(n).toBeGreaterThanOrEqual(1);
    const row = await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.status).toBe('collected');
    expect(row.confirmationOverdueAt).not.toBeNull();
    expect(ctx.mail.lastTo(genOwner.email, 'collection_confirmation_reminder')?.data.request_id).toBeDefined();
    // Running again does not re-flag or re-send for the same request.
    const sent = ctx.mail.captured.filter((m) => m.template === 'collection_confirmation_reminder' && m.data.request_id === c.id).length;
    await svc.runConfirmationReminders(new Date(Date.now() + 50 * 3600_000));
    expect(ctx.mail.captured.filter((m) => m.template === 'collection_confirmation_reminder' && m.data.request_id === c.id).length).toBe(sent);
    // Before the threshold nothing happens.
    const fresh = await collected();
    await svc.runConfirmationReminders(new Date());
    expect((await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: fresh.id } })).confirmationOverdueAt).toBeNull();
    // The generator can still confirm; that clears the overdue flag.
    const conf = await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/confirm`).set(as(genOwner, gen.id));
    expect(conf.status).toBe(200);
    expect(conf.body.confirmation_overdue).toBe(false);
  });
});

describe('M2 offline settlements (Category B: reported, never processed by COSMY)', () => {
  const report = (s: Session, orgId: string, id: string, rid: string, extra: Record<string, unknown> = {}) =>
    http(ctx).post(`${API}/collections/${id}/records/${rid}/settlements`).set(as(s, orgId)).set(idem())
      .send({ amount_paise: '225000', method: 'UPI', reference_no: `SYN-UTR-${crypto.randomBytes(4).toString('hex')}`, settled_on: '2026-11-20', ...extra });

  it('report → counterparty confirms; reporter cannot confirm; withdraw only before the counterparty acts', async () => {
    const c = await confirmed();
    const r = await report(aggOwner, agg.id, c.id, c.rid);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'reported', payer_org_id: agg.id, payee_org_id: gen.id, reported_amount_paise: '225000', context: 'collection' });
    expect(r.body.notice).toMatch(/COSMY Group does not process, hold or verify/);
    expect((await http(ctx).post(`${API}/settlements/${r.body.id}/confirm`).set(as(aggOwner, agg.id)).set(idem())).status).toBe(403);
    expect((await http(ctx).post(`${API}/settlements/${r.body.id}/confirm`).set(as(otherGenOwner, otherGen.id)).set(idem())).status).toBe(404);
    const ok = await http(ctx).post(`${API}/settlements/${r.body.id}/confirm`).set(as(genOwner, gen.id)).set(idem());
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('confirmed');
    expect((await http(ctx).post(`${API}/settlements/${r.body.id}/withdraw`).set(as(aggOwner, agg.id))).status).toBe(409);

    const w = await report(genOwner, gen.id, c.id, c.rid);
    expect((await http(ctx).post(`${API}/settlements/${w.body.id}/withdraw`).set(as(aggOwner, agg.id))).status).toBe(403);
    const wd = await http(ctx).post(`${API}/settlements/${w.body.id}/withdraw`).set(as(genOwner, gen.id));
    expect(wd.body.status).toBe('voided');
  });

  it('contest opens a settlement dispute with the counter figure; a duplicate reference raises a flag, not a block', async () => {
    const c = await confirmed();
    const ref = `SYN-UTR-${crypto.randomBytes(4).toString('hex')}`;
    const r1 = await report(aggOwner, agg.id, c.id, c.rid, { reference_no: ref });
    const r2 = await report(aggOwner, agg.id, c.id, c.rid, { reference_no: ref, amount_paise: '1000' });
    expect(r2.status).toBe(201);
    expect(await ctx.owner.fraudFlag.count({ where: { resourceId: r2.body.id, ruleCode: 'settlement_duplicate_reference' } })).toBe(1);
    const ct = await http(ctx).post(`${API}/settlements/${r1.body.id}/contest`).set(as(genOwner, gen.id)).set(idem())
      .send({ counter_reported_amount_paise: '200000', note: 'We received ₹2,000.00, not ₹2,250.00' });
    expect(ct.status).toBe(200);
    expect(ct.body).toMatchObject({ status: 'contested', counter_reported_amount_paise: '200000' });
    const d = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: ct.body.dispute_id } });
    expect(d).toMatchObject({ category: 'settlement', subjectType: 'settlement', subjectId: r1.body.id, status: 'open' });
    // Report on a request still in progress is refused; amounts must be positive integers of paise.
    const r = await newRequest();
    expect((await report(genOwner, gen.id, r.id, crypto.randomUUID())).status).toBe(404);
    expect((await report(aggOwner, agg.id, c.id, c.rid, { amount_paise: '12.50' })).status).toBe(400);
  });

  it('TM-D7: one-sided reports older than 7 days are flagged for review; nothing is auto-confirmed', async () => {
    const c = await confirmed();
    const r = await report(aggOwner, agg.id, c.id, c.rid);
    const n = await ctx.app.get(SettlementsService).flagStaleOneSided(new Date(Date.now() + 8 * 86400_000));
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await ctx.owner.fraudFlag.count({ where: { resourceId: r.body.id, ruleCode: 'settlement_one_sided_stale' } })).toBe(1);
    expect((await ctx.owner.offlineSettlementRecord.findUniqueOrThrow({ where: { id: r.body.id } })).status).toBe('reported');
  });

  it('§7.1: no settlement route or table refers to a gateway, wallet or escrow', async () => {
    const cols = await ctx.owner.$queryRawUnsafe<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'offline_settlement_records'`);
    expect(cols.map((c) => c.column_name).filter((n) => /gateway|wallet|escrow|balance|razorpay|payment_id/.test(n))).toEqual([]);
    const fks = await ctx.owner.$queryRawUnsafe<{ ref: string }[]>(
      `SELECT ccu.table_name AS ref FROM information_schema.table_constraints tc
         JOIN information_schema.constraint_column_usage ccu ON tc.constraint_name = ccu.constraint_name
        WHERE tc.table_name = 'offline_settlement_records' AND tc.constraint_type = 'FOREIGN KEY'`);
    expect(fks.map((f) => f.ref).filter((t) => /gateway|course_payment|commission/.test(t))).toEqual([]);
  });
});

describe('M2 exports and cross-tenant isolation', () => {
  it('the generator downloads its UCO disposal register as CSV; other org types cannot', async () => {
    await confirmed();
    const res = await http(ctx).get(`${API}/orgs/${gen.id}/exports/uco-disposal.csv`).set(as(genOwner, gen.id));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('collection_date,site_name,site_pincode,quantity_kg,quantity_l,collected_by_aggregator,aggregator_fssai_recognition_ref,aggregator_fssai_recognised,record_id,record_status');
    expect(lines.some((l) => l.includes('SYN-FSSAI-RUCO-1') && l.includes(',confirmed'))).toBe(true);
    const asAgg = await http(ctx).get(`${API}/orgs/${agg.id}/exports/uco-disposal.csv`).set(as(aggOwner, agg.id));
    expect(asAgg.status).toBe(422);
    expect((await http(ctx).get(`${API}/orgs/${gen.id}/exports/uco-disposal.csv`).set(as(otherGenOwner, otherGen.id))).status).toBe(404);
  });

  it('S-01 (collections): another generator, another aggregator and their agents get 404 for every operation', async () => {
    const c = await collected();
    const otherAggOwner = await newUser(ctx, 'm2agg3');
    const otherAgg = await verifiedOrg(ctx, otherAggOwner, compliance, 'aggregator');
    await ctx.owner.aggregator.update({ where: { orgId: otherAgg.id }, data: { capabilityStatus: 'approved' } });
    const probes: [string, string, Record<string, unknown>?][] = [
      ['get', `/collections/${c.id}`], ['post', `/collections/${c.id}/accept`], ['post', `/collections/${c.id}/decline`, { reason: 'not ours at all' }],
      ['post', `/collections/${c.id}/cancel`, { reason: 'not ours at all' }],
      ['post', `/collections/${c.id}/records/${c.rid}/aggregator-confirm`], ['post', `/collections/${c.id}/records/${c.rid}/confirm`],
      ['post', `/collections/${c.id}/records/${c.rid}/dispute`, { description: 'not ours at all' }],
      ['get', `/collections/${c.id}/records/${c.rid}/settlements`],
    ];
    const leaks: string[] = [];
    for (const [s, org] of [[otherGenOwner, otherGen.id], [otherAggOwner, otherAgg.id]] as [Session, string][]) {
      for (const [m, p, b] of probes) {
        const req = m === 'get' ? http(ctx).get(`${API}${p}`) : http(ctx).post(`${API}${p}`).send(b ?? {});
        const res = await req.set(as(s, org));
        if (res.status !== 404) leaks.push(`${m} ${p} → ${res.status}`);
      }
      const list = await http(ctx).get(`${API}/collections`).set(as(s, org));
      if (list.body.some((x: { id: string }) => x.id === c.id)) leaks.push('list');
    }
    expect(leaks).toEqual([]);
  });
});
