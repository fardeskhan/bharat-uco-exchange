import * as crypto from 'node:crypto';
import { bearer, createOrg, http, reauth, Session, StaffSession, TestCtx } from './helpers';

export const REQUIRED_DOCS: Record<string, string[]> = {
  generator: ['pan_card', 'fssai_licence'],
  aggregator: ['pan_card', 'business_registration', 'storage_site_evidence', 'weighing_scale_details'],
  buyer: ['pan_card', 'company_registration', 'registered_address_proof', 'facility_details', 'intended_use_declaration'],
};

function pdf(): Buffer {
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(200)]);
}

async function put(url: string, mime: string, body: Buffer) {
  const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': mime }, body: new Uint8Array(body) });
  if (!r.ok) throw new Error(`PUT failed ${r.status}`);
}

/** Participant KYC upload → verified file id. */
export async function uploadKyc(ctx: TestCtx, s: Session, orgId: string): Promise<string> {
  const body = pdf();
  const u = await http(ctx).post('/api/v1/files/upload-url').set(bearer(s)).set('X-Org-Id', orgId)
    .send({ purpose: 'kyc', mime: 'application/pdf', size_bytes: body.length });
  if (u.status !== 201) throw new Error(`upload-url ${u.status} ${JSON.stringify(u.body)}`);
  await put(u.body.upload_url, 'application/pdf', body);
  const c = await http(ctx).post(`/api/v1/files/${u.body.file_id}/complete`).set(bearer(s)).set('X-Org-Id', orgId);
  if (c.status !== 200) throw new Error(`complete ${c.status}`);
  return u.body.file_id;
}

export async function addDoc(ctx: TestCtx, s: Session, orgId: string, docType: string, extra: Record<string, unknown> = {}) {
  const fileId = await uploadKyc(ctx, s, orgId);
  return http(ctx).post(`/api/v1/orgs/${orgId}/documents`).set(bearer(s)).set('X-Org-Id', orgId).set('Idempotency-Key', crypto.randomUUID())
    .send({ file_id: fileId, doc_type: docType, ...extra });
}

/** Compliance uploads portal-check evidence for an org → verified file id. */
export async function staffEvidence(ctx: TestCtx, staff: StaffSession, orgId: string): Promise<string> {
  const body = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(80)]);
  const u = await http(ctx).post(`/api/v1/admin/orgs/${orgId}/evidence/upload-url`).set(bearer(staff)).send({ mime: 'image/png', size_bytes: body.length });
  if (u.status !== 201) throw new Error(`staff upload-url ${u.status} ${JSON.stringify(u.body)}`);
  await put(u.body.upload_url, 'image/png', body);
  const c = await http(ctx).post(`/api/v1/admin/files/${u.body.file_id}/complete`).set(bearer(staff));
  if (c.status !== 200) throw new Error(`staff complete ${c.status}`);
  return u.body.file_id;
}

export async function prepareAndSubmit(ctx: TestCtx, s: Session, orgId: string, orgType: string) {
  const v = await http(ctx).get('/api/v1/me').set(bearer(s));
  void v;
  await http(ctx).post(`/api/v1/orgs/${orgId}/agreement`).set(bearer(s)).set('X-Org-Id', orgId).send({ version: 'pilot-draft-1' });
  for (const d of REQUIRED_DOCS[orgType]) {
    const r = await addDoc(ctx, s, orgId, d);
    if (r.status !== 201) throw new Error(`doc ${d} ${r.status} ${JSON.stringify(r.body)}`);
  }
  return http(ctx).post(`/api/v1/orgs/${orgId}/submit-verification`).set(bearer(s)).set('X-Org-Id', orgId);
}

/** A checklist result that passes every item of the provisional v1 checklist (no GSTIN → if_gstin items are "na"). */
export async function passingChecklist(ctx: TestCtx, staff: StaffSession, orgId: string, orgType: string) {
  const c = await ctx.owner.verificationChecklist.findFirstOrThrow({ where: { orgType, status: 'active' } });
  const items = c.items as { code: string; required: string; portal_check: boolean }[];
  const out = [];
  for (const i of items) {
    if (i.required === 'always') {
      out.push({ code: i.code, result: 'pass', ...(i.portal_check ? { evidence_file_id: await staffEvidence(ctx, staff, orgId) } : {}) });
    } else {
      out.push({ code: i.code, result: 'na' });
    }
  }
  return out;
}

/** Creates an org of the given type and takes it all the way to `verified` through the real API. */
export async function verifiedOrg(ctx: TestCtx, owner: Session, compliance: StaffSession, orgType: 'generator' | 'aggregator' | 'buyer') {
  const org = await createOrg(ctx, owner, orgType, { gstin_exemption_reason: 'Synthetic: below GST registration threshold' });
  const sub = await prepareAndSubmit(ctx, owner, org.id, orgType);
  if (sub.status !== 200) throw new Error(`submit ${sub.status} ${JSON.stringify(sub.body)}`);
  const checklist = await passingChecklist(ctx, compliance, org.id, orgType);
  const d = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(compliance)).send({ decision: 'verified', checklist });
  if (d.status !== 200) throw new Error(`verify ${d.status} ${JSON.stringify(d.body)}`);
  return org;
}

export async function approveAction(ctx: TestCtx, checker: StaffSession, actionId: string) {
  return http(ctx).post(`/api/v1/admin/actions/${actionId}/approve`).set(bearer(checker)).send(await reauth(checker));
}
