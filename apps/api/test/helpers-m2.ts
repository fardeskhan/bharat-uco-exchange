import * as crypto from 'node:crypto';
import { bearer, http, newStaff, newUser, Session, StaffSession, TestCtx } from './helpers';
import { verifiedOrg } from './helpers-m1';

// Collection fixtures for M3+ tests: a verified generator with a site, a verified aggregator with an approved capability that
// the site is assigned to, and an agent. Fixture shortcuts (owner client): capability = approved, site → aggregator,
// agent membership (their real flows are covered by onboarding.test.ts / IMPL-21).

export const ROLE = { owner: '0195f000-0000-7000-8000-000000000101', staff: '0195f000-0000-7000-8000-000000000102',
  agent: '0195f000-0000-7000-8000-000000000104' };
const API = '/api/v1';

export interface CollectionWorld {
  compliance: StaffSession;
  genOwner: Session; aggOwner: Session; agent: Session;
  gen: { id: string }; agg: { id: string }; siteId: string;
}

export function as(s: Session, orgId: string) {
  return { ...bearer(s), 'X-Org-Id': orgId };
}

export async function evidenceFile(ctx: TestCtx, s: Session, orgId: string): Promise<string> {
  const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(120)]);
  const u = await http(ctx).post(`${API}/files/upload-url`).set(as(s, orgId)).send({ purpose: 'evidence', mime: 'image/png', size_bytes: body.length });
  if (u.status !== 201) throw new Error(`upload-url ${u.status} ${JSON.stringify(u.body)}`);
  const put = await fetch(u.body.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(body) });
  if (!put.ok) throw new Error(`put ${put.status}`);
  const c = await http(ctx).post(`${API}/files/${u.body.file_id}/complete`).set(as(s, orgId));
  if (c.status !== 200) throw new Error(`complete ${c.status}`);
  return u.body.file_id;
}

export async function approvedAggregator(ctx: TestCtx, owner: Session, compliance: StaffSession) {
  const agg = await verifiedOrg(ctx, owner, compliance, 'aggregator');
  await ctx.owner.aggregator.upsert({ where: { orgId: agg.id }, update: { capabilityStatus: 'approved', approvedAt: new Date() },
    create: { orgId: agg.id, capabilityStatus: 'approved', approvedAt: new Date(), fssaiRecognitionRef: 'SYN-FSSAI-RUCO-2' } });
  return agg;
}

export async function collectionWorld(ctx: TestCtx, prefix: string): Promise<CollectionWorld> {
  const compliance = await newStaff(ctx, ['compliance'], `${prefix}comp`);
  const genOwner = await newUser(ctx, `${prefix}gen`);
  const aggOwner = await newUser(ctx, `${prefix}agg`);
  const agent = await newUser(ctx, `${prefix}agent`);
  const gen = await verifiedOrg(ctx, genOwner, compliance, 'generator');
  const agg = await approvedAggregator(ctx, aggOwner, compliance);
  await ctx.owner.organizationMember.create({ data: { orgId: agg.id, userId: agent.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() } });
  const s = await http(ctx).post(`${API}/orgs/${gen.id}/sites`).set(as(genOwner, gen.id))
    .send({ name: 'Synthetic Kitchen M3', address: '1 Synthetic Road, Test Nagar', pincode: '431001', lat: '19.876165', lng: '75.343314' });
  if (s.status !== 201) throw new Error(`site ${s.status}`);
  await ctx.owner.site.update({ where: { id: s.body.id }, data: { assignedAggregatorOrgId: agg.id } });
  return { compliance, genOwner, aggOwner, agent, gen, agg, siteId: s.body.id };
}

async function ok(res: { status: number; body: unknown }, expected: number, what: string) {
  if (res.status !== expected) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
}

/** A collection taken to `collected` with an aggregator-reviewed record. Returns request and record ids. */
export async function collectedRecord(ctx: TestCtx, w: CollectionWorld, qty = '48.500') {
  const r = await http(ctx).post(`${API}/collections`).set(as(w.genOwner, w.gen.id)).set('Idempotency-Key', crypto.randomUUID())
    .send({ site_id: w.siteId, est_qty: qty, unit: 'kg', uco_type: 'used_cooking_oil', preferred_date: '2026-11-20' });
  await ok(r, 201, 'create');
  const id = r.body.id as string;
  await ok(await http(ctx).post(`${API}/collections/${id}/accept`).set(as(w.aggOwner, w.agg.id)), 200, 'accept');
  await ok(await http(ctx).post(`${API}/collections/${id}/schedule`).set(as(w.aggOwner, w.agg.id))
    .send({ slot_start: '2026-11-20T10:00:00+05:30', slot_end: '2026-11-20T12:00:00+05:30', agent_user_id: w.agent.userId }), 200, 'schedule');
  await ok(await http(ctx).post(`${API}/collections/${id}/start`).set(as(w.agent, w.agg.id)), 200, 'start');
  const photo = await evidenceFile(ctx, w.agent, w.agg.id);
  const rec = await http(ctx).post(`${API}/collections/${id}/records`).set(as(w.agent, w.agg.id)).set('Idempotency-Key', crypto.randomUUID())
    .send({ qty, unit: 'kg', measurement_method: 'platform_scale', quality: { water: 'none' }, evidence: [{ file_id: photo, kind: 'scale_photo' }] });
  await ok(rec, 201, 'record');
  await ok(await http(ctx).post(`${API}/collections/${id}/records/${rec.body.id}/aggregator-confirm`).set(as(w.aggOwner, w.agg.id)), 200, 'review');
  return { id, rid: rec.body.id as string };
}

/** …and confirmed by the generator. */
export async function confirmedRecord(ctx: TestCtx, w: CollectionWorld, qty = '48.500') {
  const c = await collectedRecord(ctx, w, qty);
  await ok(await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/confirm`).set(as(w.genOwner, w.gen.id)), 200, 'confirm');
  return c;
}
