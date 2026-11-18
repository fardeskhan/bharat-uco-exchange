import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationService } from '../src/modules/organizations/verification.service';
import { bearer, createOrg, http, login, newStaff, newUser, register, startApp, StaffSession, syntheticPan, TestCtx } from './helpers';
import { addDoc, approveAction, passingChecklist, prepareAndSubmit, REQUIRED_DOCS, staffEvidence, uploadKyc, verifiedOrg } from './helpers-m1';

let ctx: TestCtx;
let comp: StaffSession;
let sa: StaffSession;

beforeAll(async () => {
  ctx = await startApp();
  comp = await newStaff(ctx, ['compliance'], 'comp');
  sa = await newStaff(ctx, ['super_admin'], 'sa');
});
afterAll(async () => { await ctx.close(); });

const exempt = { gstin_exemption_reason: 'Synthetic: below GST registration threshold' };

describe('Documents and submission (v3.2 §4.1, §11.2, §13.3)', () => {
  it('registers KYC documents from verified uploads; a new upload of the same type supersedes, never overwrites', async () => {
    const s = await newUser(ctx, 'doc');
    const org = await createOrg(ctx, s, 'generator', exempt);
    const first = await addDoc(ctx, s, org.id, 'pan_card', { doc_number: 'SYNTH-1' });
    expect(first.status).toBe(201);
    const second = await addDoc(ctx, s, org.id, 'pan_card');
    expect(second.status).toBe(201);
    expect(second.body.supersedes_id).toBe(first.body.id);
    const rows = await ctx.owner.document.findMany({ where: { orgId: org.id, docType: 'pan_card' } });
    expect(rows.map((r) => r.status).sort()).toEqual(['superseded', 'uploaded']);
  });

  it('rejects document types outside the checklist, unverified files and other orgs\' files', async () => {
    const s = await newUser(ctx, 'doc2');
    const org = await createOrg(ctx, s, 'buyer', exempt);
    expect((await addDoc(ctx, s, org.id, 'passport_scan')).status).toBe(422);
    const other = await newUser(ctx, 'doc3');
    const otherOrg = await createOrg(ctx, other, 'buyer', exempt);
    const foreignFile = await uploadKyc(ctx, other, otherOrg.id);
    const res = await http(ctx).post(`/api/v1/orgs/${org.id}/documents`).set(bearer(s)).set('X-Org-Id', org.id).set('Idempotency-Key', crypto.randomUUID())
      .send({ file_id: foreignFile, doc_type: 'pan_card' });
    expect(res.status).toBe(404);
    const pending = await http(ctx).post('/api/v1/files/upload-url').set(bearer(s)).set('X-Org-Id', org.id).send({ purpose: 'kyc', mime: 'application/pdf', size_bytes: 100 });
    const notDone = await http(ctx).post(`/api/v1/orgs/${org.id}/documents`).set(bearer(s)).set('X-Org-Id', org.id).set('Idempotency-Key', crypto.randomUUID())
      .send({ file_id: pending.body.file_id, doc_type: 'pan_card' });
    expect(notDone.status).toBe(422);
    expect(notDone.body.error.code).toBe('FILE_NOT_VERIFIED');
  });

  it('submission lists exactly what is missing; the agreement must be the current version; owner only', async () => {
    const s = await newUser(ctx, 'sub');
    const org = await createOrg(ctx, s, 'aggregator');
    const r1 = await http(ctx).post(`/api/v1/orgs/${org.id}/submit-verification`).set(bearer(s)).set('X-Org-Id', org.id);
    expect(r1.status).toBe(422);
    expect(r1.body.error.details.missing).toEqual(expect.arrayContaining(['gstin_or_exemption_reason', 'agreement', ...REQUIRED_DOCS.aggregator]));
    const wrong = await http(ctx).post(`/api/v1/orgs/${org.id}/agreement`).set(bearer(s)).set('X-Org-Id', org.id).send({ version: 'old-1' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('AGREEMENT_OUTDATED');

    const ok = await createOrg(ctx, await newUser(ctx, 'sub2').then((u) => (s2 = u)), 'aggregator', exempt);
    const sub = await prepareAndSubmit(ctx, s2, ok.id, 'aggregator');
    expect(sub.status).toBe(200);
    expect(sub.body.verification_status).toBe('pending_review');
    const again = await http(ctx).post(`/api/v1/orgs/${ok.id}/submit-verification`).set(bearer(s2)).set('X-Org-Id', ok.id);
    expect(again.status).toBe(409);
  });
});
let s2: Awaited<ReturnType<typeof newUser>>;

describe('Compliance decisions (§11.2, B14/B15, G-01, ORG-02)', () => {
  it('verifies against the checklist with portal evidence; documents accepted; decision row recorded; owner notified', async () => {
    const s = await newUser(ctx, 'ver');
    const org = await verifiedOrg(ctx, s, comp, 'generator');
    const row = await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } });
    expect(row.verificationStatus).toBe('verified');
    expect(row.verificationChecklistVersion).toBe('1');
    expect(await ctx.owner.document.count({ where: { orgId: org.id, status: 'accepted' } })).toBe(REQUIRED_DOCS.generator.length);
    const v = await ctx.owner.organizationVerification.findFirstOrThrow({ where: { orgId: org.id } });
    expect(v.decision).toBe('verified');
    expect(v.reviewerId).toBe(comp.userId);
    expect(ctx.mail.lastTo(s.email, 'org_verified')).toBeDefined();
  });

  it('ORG-02: a verified org without GSTIN keeps its exemption reason and shows the legal name as display name', async () => {
    const s = await newUser(ctx, 'org02');
    const org = await verifiedOrg(ctx, s, comp, 'buyer');
    const view = await http(ctx).get(`/api/v1/orgs/${org.id}`).set(bearer(s)).set('X-Org-Id', org.id);
    expect(view.body.gstin).toBeNull();
    expect(view.body.gstin_exempt).toBe(true);
    expect(view.body.gstin_exemption_reason).toMatch(/threshold/);
    expect(view.body.display_name).toBe(view.body.legal_name);
  });

  it('an incomplete checklist or a portal-check item without evidence is refused', async () => {
    const s = await newUser(ctx, 'inc');
    const org = await createOrg(ctx, s, 'generator', exempt);
    await prepareAndSubmit(ctx, s, org.id, 'generator');
    const missing = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp))
      .send({ decision: 'verified', checklist: [{ code: 'pan', result: 'pass' }] });
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('CHECKLIST_INCOMPLETE');
    const noEvidence = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'verified',
      checklist: [{ code: 'pan', result: 'pass' }, { code: 'gstin', result: 'na' }, { code: 'fssai', result: 'pass' }, { code: 'name_match', result: 'pass' }] });
    expect(noEvidence.status).toBe(422);
    expect(JSON.stringify(noEvidence.body.error.details)).toContain('fssai: portal-check evidence required');
  });

  it('a Compliance reviewer who is a member of the org is excluded (403 CONFLICT_OF_INTEREST)', async () => {
    const s = await newUser(ctx, 'coi');
    const org = await createOrg(ctx, s, 'buyer', exempt);
    await prepareAndSubmit(ctx, s, org.id, 'buyer');
    await ctx.owner.organizationMember.create({ data: { orgId: org.id, userId: comp.userId, roleId: '0195f000-0000-7000-8000-000000000102', status: 'active' } });
    const res = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'info_requested', note: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CONFLICT_OF_INTEREST');
  });

  it('L-01/L-02: decisions only from pending_review; info_requested → resubmit → pending_review', async () => {
    const s = await newUser(ctx, 'lc');
    const org = await createOrg(ctx, s, 'buyer', exempt);
    const early = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'info_requested', note: 'too early' });
    expect(early.status).toBe(409);
    await prepareAndSubmit(ctx, s, org.id, 'buyer');
    const info = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'info_requested', note: 'Please send a clearer facility photo' });
    expect(info.body.verification_status).toBe('info_requested');
    const re = await http(ctx).post(`/api/v1/orgs/${org.id}/submit-verification`).set(bearer(s)).set('X-Org-Id', org.id);
    expect(re.body.verification_status).toBe('pending_review');
  });

  it('G-01: in the production configuration, a checklist without counsel confirmation cannot be used to verify (422)', async () => {
    const prod = await (await import('./helpers')).startApp({ ENFORCE_COUNSEL_CONFIRMATION: 'true' });
    try {
      // Make sure the active generator checklist is unconfirmed for this test, then restore.
      const active = await prod.owner.verificationChecklist.findFirstOrThrow({ where: { orgType: 'generator', status: 'active' } });
      const tempNeeded = Boolean(active.counselConfirmedAt);
      let temp: string | null = null;
      if (tempNeeded) {
        await prod.owner.verificationChecklist.update({ where: { id: active.id }, data: { status: 'retired' } });
        temp = (await prod.owner.verificationChecklist.create({ data: { orgType: 'generator', version: 9000 + crypto.randomInt(999),
          items: active.items as object, status: 'active', note: 'test-only unconfirmed copy' } })).id;
      }
      const pc = await newStaff(prod, ['compliance'], 'pcomp');
      const s = await newUser(prod, 'g01');
      const org = await createOrg(prod, s, 'generator', exempt);
      await prepareAndSubmit(prod, s, org.id, 'generator');
      const checklist = await passingChecklist(prod, pc, org.id, 'generator');
      const res = await http(prod).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(pc)).send({ decision: 'verified', checklist });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('CHECKLIST_NOT_CONFIRMED');
      if (temp) {
        await prod.owner.verificationChecklist.update({ where: { id: temp }, data: { status: 'retired' } });
        await prod.owner.verificationChecklist.update({ where: { id: active.id }, data: { status: 'active' } });
      }
    } finally {
      await prod.close();
    }
  });

  it('reject needs a reason code and starts a cooldown: the same PAN cannot re-register until reapply_after', async () => {
    const s = await newUser(ctx, 'rej');
    const pan = syntheticPan();
    const org = await createOrg(ctx, s, 'buyer', { ...exempt, pan });
    await prepareAndSubmit(ctx, s, org.id, 'buyer');
    expect((await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'rejected' })).status).toBe(422);
    const r = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/verification`).set(bearer(comp)).send({ decision: 'rejected', reason_code: 'documents_invalid', note: 'synthetic' });
    expect(r.body.verification_status).toBe('rejected');
    const again = await http(ctx).post('/api/v1/orgs').set(bearer(s)).set('Idempotency-Key', crypto.randomUUID())
      .send({ org_type: 'buyer', legal_name: 'Second Try', pan });
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('REAPPLY_COOLDOWN');
  });

  it('TM-I2/TM-I10: a re-registration with a rejected org\'s PAN raises a duplicate-identity flag that blocks verification until handled', async () => {
    const s = await newUser(ctx, 'dup');
    const pan = syntheticPan();
    const old = await createOrg(ctx, s, 'aggregator', { ...exempt, pan });
    await prepareAndSubmit(ctx, s, old.id, 'aggregator');
    await http(ctx).post(`/api/v1/admin/orgs/${old.id}/verification`).set(bearer(comp)).send({ decision: 'rejected', reason_code: 'ineligible', note: 'synthetic' });
    await ctx.owner.organization.update({ where: { id: old.id }, data: { reapplyAfter: new Date(Date.now() - 1000) } });

    const s3 = await newUser(ctx, 'dup2');
    const fresh = await createOrg(ctx, s3, 'aggregator', { ...exempt, pan });
    const sub = await prepareAndSubmit(ctx, s3, fresh.id, 'aggregator');
    expect(sub.body.duplicate_identity_flags).toBeGreaterThan(0);
    const checklist = await passingChecklist(ctx, comp, fresh.id, 'aggregator');
    const blocked = await http(ctx).post(`/api/v1/admin/orgs/${fresh.id}/verification`).set(bearer(comp)).send({ decision: 'verified', checklist });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('UNRESOLVED_FLAGS');
    const flag = (await http(ctx).get('/api/v1/admin/fraud-flags?status=open').set(bearer(comp))).body.find((f: { org_id: string }) => f.org_id === fresh.id);
    expect(flag.rule_code).toBe('duplicate_identity');
    expect((await http(ctx).post(`/api/v1/admin/fraud-flags/${flag.id}/action`).set(bearer(comp)).send({ decision: 'dismissed', note: 'Same owner, legitimate re-application' })).status).toBe(200);
    expect((await http(ctx).post(`/api/v1/admin/orgs/${fresh.id}/verification`).set(bearer(comp)).send({ decision: 'verified', checklist })).status).toBe(200);
  });

  it('revocation is maker-checker; the decision row is append-only (S-17)', async () => {
    const s = await newUser(ctx, 'rev');
    const org = await verifiedOrg(ctx, s, comp, 'generator');
    const p = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/revoke-verification`).set(bearer(comp)).send({ reason: 'Licence withdrawn (synthetic)' });
    expect(p.status).toBe(202);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).verificationStatus).toBe('verified');
    expect((await approveAction(ctx, sa, p.body.id)).status).toBe(200);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).verificationStatus).toBe('revoked');
    const rv = await ctx.owner.organizationVerification.findFirstOrThrow({ where: { orgId: org.id, decision: 'revoked' } });
    expect(rv.adminActionId).toBe(p.body.id);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE organization_verifications SET note = 'x' WHERE id = '${rv.id}'`)).rejects.toThrow(/permission denied/i);
  });

  it('daily job: a required document past expiry moves a verified org to expired and notifies the owner', async () => {
    const s = await newUser(ctx, 'exp');
    const org = await verifiedOrg(ctx, s, comp, 'generator');
    await ctx.owner.document.updateMany({ where: { orgId: org.id, docType: 'fssai_licence', status: 'accepted' }, data: { expiresOn: new Date('2026-01-01') } });
    expect(await ctx.app.get(VerificationService).runDocumentExpiry(new Date())).toBeGreaterThan(0);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).verificationStatus).toBe('expired');
    expect(ctx.mail.lastTo(s.email, 'org_verification_expired')).toBeDefined();
  });

  it('staff can view a document only with a logged reason', async () => {
    const s = await newUser(ctx, 'view');
    const org = await createOrg(ctx, s, 'buyer', exempt);
    const fileId = await uploadKyc(ctx, s, org.id);
    expect((await http(ctx).post(`/api/v1/admin/files/${fileId}/view`).set(bearer(comp)).send({})).status).toBe(400);
    const ok = await http(ctx).post(`/api/v1/admin/files/${fileId}/view`).set(bearer(comp)).send({ reason_code: 'verification_review' });
    expect(ok.status).toBe(200);
    expect(await ctx.owner.auditLog.count({ where: { action: 'document.viewed', resourceId: fileId, actorUserId: comp.userId } })).toBe(1);
  });

  it('a new checklist version needs a counsel reference and maker-checker; it retires the previous version', async () => {
    const items = [{ code: 'pan', label: 'PAN card', doc_type: 'pan_card', required: 'always', portal_check: false }];
    const noRef = await http(ctx).post('/api/v1/admin/settings/verification-checklists').set(bearer(comp)).send({ org_type: 'generator', items, counsel_ref: '', reason: 'New version (synthetic)' });
    expect(noRef.status).toBe(400);
    const p = await http(ctx).post('/api/v1/admin/settings/verification-checklists').set(bearer(comp))
      .send({ org_type: 'buyer', items: [...(await ctx.owner.verificationChecklist.findFirstOrThrow({ where: { orgType: 'buyer', status: 'active' } })).items as object[]],
        counsel_ref: 'COUNSEL-TEST-REF-1', reason: 'Counsel confirmed (synthetic test)' });
    expect(p.status).toBe(202);
    expect((await approveAction(ctx, sa, p.body.id)).status).toBe(200);
    const active = await ctx.owner.verificationChecklist.findFirstOrThrow({ where: { orgType: 'buyer', status: 'active' } });
    expect(active.counselRef).toBe('COUNSEL-TEST-REF-1');
    expect(active.counselConfirmedAt).not.toBeNull();
    expect(await ctx.owner.verificationChecklist.count({ where: { orgType: 'buyer', status: 'active' } })).toBe(1);
  });

  it('the COSMY internal-unit flag changes only through maker-checker with CORP-01 evidence', async () => {
    const s = await newUser(ctx, 'cosmyagg');
    const org = await createOrg(ctx, s, 'aggregator', exempt);
    const bad = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/internal-unit`).set(bearer(comp)).send({ value: true, corp01_evidence_ref: '', reason: 'synthetic' });
    expect(bad.status).toBe(400);
    const p = await http(ctx).post(`/api/v1/admin/orgs/${org.id}/internal-unit`).set(bearer(comp)).send({ value: true, corp01_evidence_ref: 'CORP-01-TEST', reason: 'COSMY Aggregation unit (synthetic)' });
    expect(p.status).toBe(202);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).isCosmyInternalUnit).toBe(false);
    expect((await approveAction(ctx, sa, p.body.id)).status).toBe(200);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: org.id } })).isCosmyInternalUnit).toBe(true);
    const gen = await createOrg(ctx, await newUser(ctx, 'gen'), 'generator', exempt);
    expect((await http(ctx).post(`/api/v1/admin/orgs/${gen.id}/internal-unit`).set(bearer(comp)).send({ value: true, corp01_evidence_ref: 'X-1', reason: 'not an aggregator' })).status).toBe(422);
  });

  it('only the owner can accept the agreement and submit; staff members get 403', async () => {
    const s = await newUser(ctx, 'own');
    const org = await createOrg(ctx, s, 'buyer', exempt);
    const email = await register(ctx);
    await http(ctx).post(`/api/v1/orgs/${org.id}/members`).set(bearer(s)).set('X-Org-Id', org.id).send({ email, role: 'org_staff' });
    const staff = await login(ctx, email);
    await http(ctx).post('/api/v1/orgs/invitations/accept').set(bearer(staff)).send({ token: ctx.mail.lastTo(email, 'org_invitation')!.data.token });
    expect((await http(ctx).post(`/api/v1/orgs/${org.id}/submit-verification`).set(bearer(staff)).set('X-Org-Id', org.id)).status).toBe(403);
    expect((await http(ctx).post(`/api/v1/orgs/${org.id}/agreement`).set(bearer(staff)).set('X-Org-Id', org.id).send({ version: 'pilot-draft-1' })).status).toBe(403);
    void staffEvidence;
  });
});
