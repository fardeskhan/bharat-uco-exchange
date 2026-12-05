import { createHash } from 'node:crypto';
import jsQR from 'jsqr';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AcademyService } from '../src/modules/academy/academy.service';
import { AcademyPaymentsService } from '../src/modules/academy-payments/academy-payments.service';
import { AcademyGatewayProvider, CaptureGateway } from '../src/modules/academy-payments/gateway';
import { http, newStaff, newUser, reauth, StaffSession, startApp, TestCtx } from './helpers';

// Release B: Bharat UCO Academy (v3.2 §8, §11.4–11.9, §11.17, §13.4). The payment gateway is the local capture simulator with real HMAC
// signatures; nothing here touches Razorpay, and live use stays blocked (config refuses live keys). Synthetic data only.

const API = '/api/v1';
let ctx: TestCtx;
let gw: CaptureGateway;
let admin: StaffSession;
let fin1: StaffSession;
let fin2: StaffSession;
let sa: StaffSession;
let courseId: string;
let quizId: string;
let terms: { course: string; refund: string };
const PRICE = 299900n; // ₹2,999

const bearer = (s: { token: string }) => ({ Authorization: `Bearer ${s.token}` });
const post = (s: { token: string }, path: string, body: object = {}) => http(ctx).post(`${API}${path}`).set(bearer(s)).set('Idempotency-Key', crypto.randomUUID()).send(body);
const get = (s: { token: string } | null, path: string) => (s ? http(ctx).get(`${API}${path}`).set(bearer(s)) : http(ctx).get(`${API}${path}`));
async function approve(id: string, who: StaffSession) {
  return http(ctx).post(`${API}/admin/actions/${id}/approve`).set(bearer(who)).send(await reauth(who));
}
async function publishTerms(counselRef: string | null) {
  const out: Record<string, string> = {};
  for (const kind of ['course_terms', 'refund_policy'] as const) {
    const p = await post(admin, '/admin/academy/terms-versions', { course_id: null, kind, body: `Synthetic ${kind} text for tests, version under test.`,
      counsel_ref: counselRef, reason: 'Publish synthetic terms' });
    expect(p.status).toBe(202);
    const a = await approve(p.body.id, fin1);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    out[kind] = a.body.result?.id ?? (await ctx.owner.academyTermsVersion.findFirstOrThrow({ where: { kind }, orderBy: { version: 'desc' } })).id;
  }
  return { course: out.course_terms, refund: out.refund_policy };
}
/** A student who has checked out and paid (verified): returns the enrollment, order and transaction. */
async function paidStudent(prefix: string) {
  const s = await newUser(ctx, prefix);
  const c = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const pay = gw.pay(c.body.payment.gateway_order_id);
  const v = await post(s, '/academy/payments/verify', { gateway_order_id: pay.razorpay_order_id, gateway_payment_id: pay.razorpay_payment_id, signature: pay.razorpay_signature });
  expect([v.status, v.body.enrollment_status]).toEqual([200, 'active']);
  const txn = await ctx.owner.coursePaymentTransaction.findUniqueOrThrow({ where: { gatewayPaymentId: pay.razorpay_payment_id } });
  return { s, enrollmentId: c.body.enrollment_id as string, orderId: c.body.payment.order_id as string, pay, txn };
}
/** Reads the QR squares drawn in a certificate PDF (uncompressed vector `re` operators), rasterises them and decodes with jsQR. */
function decodePdfQr(pdf: Buffer): string | null {
  const rects = [...pdf.toString('latin1').matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re$/gm)].map((m) => m.slice(1, 5).map(Number));
  if (!rects.length) return null;
  const m = rects[0]![2]!;
  const x0 = Math.min(...rects.map((r) => r[0]!));
  const top = Math.max(...rects.map((r) => r[1]! + m));
  const n = Math.round((Math.max(...rects.map((r) => r[0]! + m)) - x0) / m);
  const quiet = 4;
  const px = 4;
  const side = (n + 2 * quiet) * px;
  const img = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [x, y] of rects) {
    const c = Math.round((x! - x0) / m) + quiet;
    const r = Math.round((top - (y! + m)) / m) + quiet;
    for (let dy = 0; dy < px; dy++) for (let dx = 0; dx < px; dx++) {
      const i = ((r * px + dy) * side + (c * px + dx)) * 4;
      img[i] = 0; img[i + 1] = 0; img[i + 2] = 0;
    }
  }
  return jsQR(img, side, side)?.data ?? null;
}
function webhook(event: string, payload: Record<string, unknown>) {
  const w = gw.webhook(event, payload);
  return http(ctx).post(`${API}/academy-payments/webhook`).set({ 'Content-Type': 'application/json', 'X-Razorpay-Signature': w.signature, 'X-Razorpay-Event-Id': w.eventId })
    .send(w.body.toString('utf8'));
}

beforeAll(async () => {
  ctx = await startApp({ ACADEMY_GATEWAY_MODE: 'capture', ACADEMY_GATEWAY_KEY_ID: 'cap_test_synthetic', ACADEMY_GATEWAY_KEY_SECRET: 'synthetic-key-secret-0123456789abcdef',
    ACADEMY_GATEWAY_WEBHOOK_SECRET: 'synthetic-webhook-secret-0123456789ab' });
  gw = ctx.app.get(AcademyGatewayProvider).gateway as CaptureGateway;
  admin = await newStaff(ctx, ['academy_admin'], 'acadm');
  fin1 = await newStaff(ctx, ['finance'], 'acfin1');
  fin2 = await newStaff(ctx, ['finance'], 'acfin2');
  sa = await newStaff(ctx, ['super_admin'], 'acsa');
  // Authoring: a course with two text lessons and a final assessment (3 of 4 questions per attempt), 1-hour cooldown.
  const c = await post(admin, '/admin/academy/courses', { slug: `uco-aggregator-${Date.now()}`, title: 'Synthetic UCO Aggregator Course', price_paise: PRICE.toString(),
    pass_mark_pct: 70, max_attempts: 3, cooldown_hours: 1 });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  courseId = c.body.id;
  const m = await post(admin, `/admin/academy/courses/${courseId}/modules`, { title: 'Handling used cooking oil' });
  for (const t of ['Collection basics', 'Storage and safety']) {
    expect((await post(admin, `/admin/academy/modules/${m.body.id}/lessons`, { title: t, type: 'text', body: `<script>x</script>Synthetic lesson: ${t}.`, est_minutes: 2 })).status).toBe(201);
  }
  const q = await post(admin, `/admin/academy/courses/${courseId}/quizzes`, { title: 'Final assessment', is_final: true, questions_per_attempt: 3, time_limit_min: 15 });
  quizId = q.body.id;
  expect((await post(admin, `/admin/academy/courses/${courseId}/publish`)).body.error.code).toBe('COURSE_INCOMPLETE');
  for (let i = 1; i <= 4; i++) {
    await post(admin, `/admin/academy/quizzes/${quizId}/questions`, { stem: `Synthetic question ${i}?`, options: [{ id: 'a', text: 'Right' }, { id: 'b', text: 'Wrong' },
      { id: 'c', text: 'Also wrong' }], correct_option_ids: ['a'] });
  }
  expect((await post(admin, `/admin/academy/courses/${courseId}/publish`)).body.status).toBe('published');
});
afterAll(async () => { await ctx.close(); });

describe('Academy lifecycle alignment (L-02)', () => {
  it('ACADEMY_ENROLLMENT_LIFECYCLE status changes equal the enrollments guard whitelist', async () => {
    const { ACADEMY_ENROLLMENT_LIFECYCLE, statusChanges } = await import('@ucoex/shared');
    const [{ def }] = await ctx.owner.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_functiondef('ucoex_academy_enrollments_guard()'::regprocedure) AS def`);
    const db = new Set([...def.matchAll(/\('([a-z_]+)', '([a-z_]+)'\)/g)].map((m) => `${m[1]}>${m[2]}`));
    expect([...db].sort()).toEqual([...statusChanges(ACADEMY_ENROLLMENT_LIFECYCLE)].sort());
  });
});

describe('Academy checkout is fail closed (§8.4 launch gate, B21)', () => {
  it('no terms → refused; unapproved terms → refused; counsel-approved terms → a gateway order at the server price', async () => {
    const s = await newUser(ctx, 'acgate');
    const cat = await get(null, '/academy/courses');
    expect(cat.body.find((x: { id: string }) => x.id === courseId).price_paise).toBe(PRICE.toString());
    const lesson = (await ctx.owner.academyLesson.findFirstOrThrow({ where: { module: { courseId } } }));
    expect(lesson.bodySanitized).not.toContain('<script>');
    const none = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: crypto.randomUUID(), refund_policy_version_id: crypto.randomUUID() });
    expect(none.body.error.code).toBe('TERMS_NOT_AVAILABLE');
    const draft = await publishTerms(null);
    const unapproved = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: draft.course, refund_policy_version_id: draft.refund });
    expect(unapproved.body.error.code).toBe('TERMS_NOT_APPROVED');
    terms = await publishTerms('SYN-COUNSEL-2026-12');
    const stale = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: draft.course, refund_policy_version_id: draft.refund });
    expect(stale.body.error.code).toBe('TERMS_CHANGED');
    const ok = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    expect([ok.status, ok.body.status, ok.body.payment.amount_paise]).toEqual([200, 'pending_payment', PRICE.toString()]);
    const lessonRes = await get(s, `/academy/lessons/${lesson.id}`);
    expect([lessonRes.status, lessonRes.body.error.code]).toEqual([403, 'NO_ACCESS']); // nothing before verified payment
  });
});

describe('Academy payment verification (two confirmations, idempotent)', () => {
  it('a forged signature is refused; a valid one plus the server fetch activates once; webhooks are verified over the raw body and deduplicated', async () => {
    const s = await newUser(ctx, 'acpay');
    const c = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    const pay = gw.pay(c.body.payment.gateway_order_id);
    const forged = await post(s, '/academy/payments/verify', { gateway_order_id: pay.razorpay_order_id, gateway_payment_id: pay.razorpay_payment_id, signature: 'f'.repeat(64) });
    expect(forged.body.error.code).toBe('SIGNATURE_INVALID');
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: c.body.enrollment_id } })).status).toBe('pending_payment');
    const v = await post(s, '/academy/payments/verify', { gateway_order_id: pay.razorpay_order_id, gateway_payment_id: pay.razorpay_payment_id, signature: pay.razorpay_signature });
    expect(v.body.enrollment_status).toBe('active');
    const again = await post(s, '/academy/payments/verify', { gateway_order_id: pay.razorpay_order_id, gateway_payment_id: pay.razorpay_payment_id, signature: pay.razorpay_signature });
    expect(again.status).toBe(200);
    expect(await ctx.owner.coursePaymentTransaction.count({ where: { gatewayPaymentId: pay.razorpay_payment_id } })).toBe(1);
    const p = await gw.fetchPayment(pay.razorpay_payment_id);
    expect((await webhook('payment.captured', { payment: { entity: p } })).status).toBe(200);
    const bad = await http(ctx).post(`${API}/academy-payments/webhook`).set({ 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'a'.repeat(64),
      'X-Razorpay-Event-Id': 'evt_forged' }).send(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: p } } }));
    expect(bad.status).toBe(400);
    const w = gw.webhook('payment.captured', { payment: { entity: { ...p, notes: { purpose: 'commission' } } } });
    await http(ctx).post(`${API}/academy-payments/webhook`).set({ 'Content-Type': 'application/json', 'X-Razorpay-Signature': w.signature, 'X-Razorpay-Event-Id': w.eventId })
      .send(w.body.toString('utf8'));
    expect((await ctx.owner.gatewayWebhookEvent.findFirstOrThrow({ where: { eventId: w.eventId } })).processStatus).toBe('ignored');
    const dup = await http(ctx).post(`${API}/academy-payments/webhook`).set({ 'Content-Type': 'application/json', 'X-Razorpay-Signature': w.signature, 'X-Razorpay-Event-Id': w.eventId })
      .send(w.body.toString('utf8'));
    expect(dup.body.duplicate).toBe(true);
  });

  it('a captured amount that does not match goes to mismatch_review and activates nothing; Finance resolves it by maker-checker', async () => {
    const s = await newUser(ctx, 'acmis');
    const c = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    const pay = gw.pay(c.body.payment.gateway_order_id, { amount: 100 });
    const v = await post(s, '/academy/payments/verify', { gateway_order_id: pay.razorpay_order_id, gateway_payment_id: pay.razorpay_payment_id, signature: pay.razorpay_signature });
    expect([v.body.order_status, v.body.enrollment_status]).toEqual(['mismatch_review', 'pending_payment']);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'academy_payment_mismatch', resourceId: c.body.payment.order_id } })).toBe(1);
    const txn = await ctx.owner.coursePaymentTransaction.findUniqueOrThrow({ where: { gatewayPaymentId: pay.razorpay_payment_id } });
    const r = await post(fin1, `/admin/academy/payments/${c.body.payment.order_id}/resolve-mismatch`, { transaction_id: txn.id, evidence: 'Synthetic: gateway rounding confirmed.', reason: 'Resolve mismatch' });
    expect((await approve(r.body.id, fin1)).status).not.toBe(200);
    expect((await approve(r.body.id, fin2)).status).toBe(200);
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: c.body.enrollment_id } })).status).toBe('active');
  });
});

describe('Learning, server-scored assessment and certificate (§8.1–8.2)', () => {
  it('minimum read time, no answers on the wire, cooldown and extra attempt, completion, certificate and public verification', async () => {
    const { s, enrollmentId } = await paidStudent('aclearn');
    const lessons = await ctx.owner.academyLesson.findMany({ where: { module: { courseId } } });
    for (const l of lessons) {
      expect((await get(s, `/academy/lessons/${l.id}`)).status).toBe(200);
      expect((await post(s, `/academy/lessons/${l.id}/progress`, { complete: true })).body.error.code).toBe('MIN_TIME_NOT_REACHED');
    }
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).firstAccessedAt).not.toBeNull();
    await ctx.owner.academyLessonProgress.updateMany({ where: { enrollmentId }, data: { firstOpenedAt: new Date(Date.now() - 10 * 60_000) } }); // simulate reading time
    for (const l of lessons) expect((await post(s, `/academy/lessons/${l.id}/progress`, { complete: true })).body.completed).toBe(true);

    const a1 = await post(s, `/academy/quizzes/${quizId}/attempts`);
    expect(a1.status).toBe(201);
    expect(JSON.stringify(a1.body)).not.toMatch(/correct/i); // §8.4: correct answers never leave the server
    const wrong = Object.fromEntries(a1.body.questions.map((q: { id: string }) => [q.id, ['b']]));
    const s1 = await post(s, `/academy/attempts/${a1.body.attempt_id}/submit`, { answers: wrong });
    expect([s1.body.passed, s1.body.score_pct]).toEqual([false, '0.00']);
    expect((await post(s, `/academy/quizzes/${quizId}/attempts`)).body.error.code).toBe('COOLDOWN');
    await post(admin, `/admin/academy/enrollments/${enrollmentId}/extra-attempt`, { quiz_id: quizId, reason: 'Synthetic: connection dropped' });
    const a2 = await post(s, `/academy/quizzes/${quizId}/attempts`);
    expect(a2.status).toBe(201);
    const right = Object.fromEntries(a2.body.questions.map((q: { id: string }) => [q.id, ['a']]));
    const s2 = await post(s, `/academy/attempts/${a2.body.attempt_id}/submit`, { answers: right });
    expect([s2.body.passed, s2.body.score_pct]).toEqual([true, '100.00']);
    await expect(ctx.appDb.academyQuizAttempt.update({ where: { id: a2.body.attempt_id }, data: { scorePct: '1' } })).rejects.toThrow(/ATTEMPT_GUARD/);

    const e = await get(s, `/academy/enrollments/${enrollmentId}`);
    expect([e.body.status, e.body.certificate.status]).toEqual(['completed', 'valid']);
    const code = e.body.certificate.verificationCode as string;
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    const pub = await get(null, `/public/certificates/verify/${code}`);
    expect(Object.keys(pub.body).sort()).toEqual(['course_title', 'holder_name', 'issued_on', 'revoked_on', 'status']);
    expect(pub.body.status).toBe('Valid');
    const pdf = await get(s, `/academy/certificates/${e.body.certificate.id}/pdf`).buffer(true);
    const cert = await ctx.owner.academyCertificate.findUniqueOrThrow({ where: { id: e.body.certificate.id } });
    expect(createHash('sha256').update(pdf.body as Buffer).digest('hex')).toBe(cert.pdfSha256);
    await expect(ctx.appDb.academyCertificate.update({ where: { id: cert.id }, data: { holderNameSnapshot: 'Someone else' } })).rejects.toThrow(/CERTIFICATE_GUARD/);
    // §8.2 QR: new certificates use layout 2; the QR drawn in the PDF itself decodes to the public verification URL.
    expect(cert.pdfLayout).toBe(2);
    await expect(ctx.appDb.academyCertificate.update({ where: { id: cert.id }, data: { pdfLayout: 1 } })).rejects.toThrow(/CERTIFICATE_GUARD/);
    const decoded = decodePdfQr(pdf.body as Buffer);
    expect(decoded).toMatch(new RegExp(`^https?://[^/]+/verify/${code}$`));
    // Layout 1 (certificates issued before the QR) still renders byte-for-byte as before: no drawing, so their stored hashes verify.
    const svc = ctx.app.get(AcademyService);
    const legacy = svc.certificatePdf({ holder: cert.holderNameSnapshot, course: cert.courseTitleSnapshot, issuedAt: cert.issuedAt, code, layout: 1 });
    expect([decodePdfQr(legacy), legacy.toString('latin1').includes(' re\n')]).toEqual([null, false]);
    expect(svc.certificatePdf({ holder: cert.holderNameSnapshot, course: cert.courseTitleSnapshot, issuedAt: cert.issuedAt, code, layout: 2 }).equals(pdf.body as Buffer)).toBe(true);

    // Revocation is maker-checker; the certificate still verifies, as Revoked (§8.2).
    const rv = await post(admin, `/admin/academy/certificates/${enrollmentId}/revoke`, { reason: 'Synthetic: identity mismatch found' });
    expect((await approve(rv.body.id, sa)).status).toBe(200);
    expect((await get(null, `/public/certificates/verify/${code}`)).body.status).toBe('Revoked');
  });
});

describe('Course price change (maker-checker, versioned)', () => {
  it('Academy Admin proposes, Finance approves; the app role cannot change a price directly; enrollments keep their snapshot', async () => {
    const before = await ctx.owner.academyEnrollment.findFirstOrThrow({ where: { courseId, status: 'active' } });
    await expect(ctx.appDb.academyCourse.update({ where: { id: courseId }, data: { pricePaise: 1n, priceVersion: { increment: 1 } } })).rejects.toThrow(/ACADEMY_GUARD/);
    const p = await post(admin, `/admin/academy/courses/${courseId}/price`, { price_paise: '349900', reason: 'Synthetic price review' });
    expect((await approve(p.body.id, fin1)).status).toBe(200);
    const c = await ctx.owner.academyCourse.findUniqueOrThrow({ where: { id: courseId } });
    expect([c.pricePaise, c.priceVersion]).toEqual([349900n, 2]);
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: before.id } })).pricePaiseSnapshot).toBe(before.pricePaiseSnapshot);
  });
});

describe('Refunds and chargebacks (§8.5, §11.17)', () => {
  it('a full refund suspends on approval, goes to the gateway once, and on processed ends access; a second Finance user approves, never the requester', async () => {
    const { enrollmentId, txn } = await paidStudent('acrefund');
    const amount = txn.amountPaise.toString();
    const tooMuch = await post(fin1, '/admin/academy/refunds', { transaction_id: txn.id, kind: 'partial', amount_paise: (txn.amountPaise + 1n).toString(), reason_code: 'goodwill',
      reason: 'Synthetic refund' });
    expect(tooMuch.body.error.code).toBe('REFUND_EXCEEDS_REMAINING');
    const r = await post(fin1, '/admin/academy/refunds', { transaction_id: txn.id, kind: 'full', amount_paise: amount, reason_code: 'before_access', reason: 'Synthetic refund' });
    expect(r.status).toBe(202);
    const refundId = r.body.target_id as string;
    expect((await approve(r.body.id, fin1)).status).not.toBe(200);
    expect((await approve(r.body.id, fin2)).status).toBe(200);
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } })).status).toBe('suspended');
    const svc = ctx.app.get(AcademyPaymentsService);
    await svc.runRefundDispatch();
    await svc.runRefundDispatch(); // idempotent: the refund id is the gateway idempotency key
    const rf = await ctx.owner.coursePaymentRefund.findUniqueOrThrow({ where: { id: refundId } });
    expect([rf.status, gw.refunds.size >= 1]).toEqual(['processing', true]);
    gw.settleRefund(rf.gatewayRefundId!, 'processed');
    expect((await webhook('refund.processed', { refund: { entity: await gw.fetchRefund(rf.gatewayRefundId!) } })).status).toBe(200);
    const e = await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    const t = await ctx.owner.coursePaymentTransaction.findUniqueOrThrow({ where: { id: txn.id } });
    expect([e.status, t.status, t.refundedAmountPaise]).toEqual(['refunded', 'refunded', txn.amountPaise]);
  });

  it('a chargeback suspends access and blocks refunds; won restores it; lost ends it', async () => {
    const won = await paidStudent('accbwon');
    const p1 = await gw.fetchPayment(won.pay.razorpay_payment_id);
    await webhook('payment.dispute.created', { payment: { entity: p1 }, dispute: { entity: { id: 'disp_syn_1', payment_id: p1.id } } });
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: won.enrollmentId } })).status).toBe('suspended');
    const blocked = await post(fin1, '/admin/academy/refunds', { transaction_id: won.txn.id, kind: 'full', amount_paise: won.txn.amountPaise.toString(), reason_code: 'policy',
      reason: 'Synthetic refund during dispute' });
    expect(blocked.body.error.code).toBe('PAYMENT_DISPUTED');
    await webhook('payment.dispute.won', { payment: { entity: p1 }, dispute: { entity: { id: 'disp_syn_1', payment_id: p1.id } } });
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: won.enrollmentId } })).status).toBe('active');

    const lost = await paidStudent('accblost');
    const p2 = await gw.fetchPayment(lost.pay.razorpay_payment_id);
    await webhook('payment.dispute.created', { payment: { entity: p2 }, dispute: { entity: { id: 'disp_syn_2', payment_id: p2.id } } });
    await webhook('payment.dispute.lost', { payment: { entity: p2 }, dispute: { entity: { id: 'disp_syn_2', payment_id: p2.id } } });
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: lost.enrollmentId } })).status).toBe('refunded');
  });

  it('an order that is never paid expires after 24 hours and the enrollment is cancelled by the reconciliation job', async () => {
    const s = await newUser(ctx, 'acexp');
    const c = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    await ctx.owner.coursePaymentOrder.update({ where: { id: c.body.payment.order_id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000), expiresAt: new Date(Date.now() - 3600_000) } });
    await ctx.app.get(AcademyPaymentsService).runReconcile(new Date());
    expect((await ctx.owner.coursePaymentOrder.findUniqueOrThrow({ where: { id: c.body.payment.order_id } })).status).toBe('expired');
    expect((await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id: c.body.enrollment_id } })).status).toBe('cancelled');
  });
});

describe('Lesson PDFs are watermarked for the student (§8.4 content protection)', () => {
  it('a PDF lesson is never a raw storage link; the download is stamped with the student name and e-mail on every page, audited, enrolled only', async () => {
    const { renderPdf } = await import('../src/platform/pdf');
    const source = renderPdf('Synthetic lesson handout', Array.from({ length: 70 }, (_, i) => ({ text: `Synthetic line ${i + 1}` }))); // two pages
    const u = await post(admin, '/admin/academy/content/upload-url', { mime: 'application/pdf', size_bytes: source.length });
    expect(u.status, JSON.stringify(u.body)).toBe(201);
    expect((await fetch(u.body.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Uint8Array(source) })).ok).toBe(true);
    expect((await post(admin, `/admin/academy/content/${u.body.file_id}/complete`)).status).toBe(200);
    const c = await post(admin, '/admin/academy/courses', { slug: `pdf-course-${Date.now()}`, title: 'Synthetic PDF Course', price_paise: '0' });
    const m = await post(admin, `/admin/academy/courses/${c.body.id}/modules`, { title: 'Handouts' });
    const l = await post(admin, `/admin/academy/modules/${m.body.id}/lessons`, { title: 'Handout', type: 'pdf', file_id: u.body.file_id, est_minutes: 3 });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    const q = await post(admin, `/admin/academy/courses/${c.body.id}/quizzes`, { title: 'Final', is_final: true, questions_per_attempt: 1, time_limit_min: 5 });
    await post(admin, `/admin/academy/quizzes/${q.body.id}/questions`, { stem: 'Synthetic?', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }], correct_option_ids: ['a'] });
    expect((await post(admin, `/admin/academy/courses/${c.body.id}/publish`)).body.status).toBe('published');

    const outsider = await newUser(ctx, 'acpdfout');
    expect((await get(outsider, `/academy/lessons/${l.body.id}/pdf`)).status).toBeGreaterThanOrEqual(403); // not enrolled
    const s = await newUser(ctx, 'acpdf');
    expect((await post(s, `/academy/courses/${c.body.id}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund })).body.status).toBe('active');
    const view = await get(s, `/academy/lessons/${l.body.id}`);
    expect([view.body.media_url, view.body.pdf_download]).toEqual([null, `/academy/lessons/${l.body.id}/pdf`]);
    const dl = await get(s, `/academy/lessons/${l.body.id}/pdf`).buffer(true);
    expect([dl.status, dl.headers['content-type']]).toEqual([200, 'application/pdf']);
    const out = dl.body as Buffer;
    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email: s.email } });
    // pdf-lib writes the stamp as hex text in Flate-compressed content streams: inflate them and count the e-mail (footer + diagonal per page).
    const hex = Buffer.from(user.email, 'latin1').toString('hex').toUpperCase();
    const { inflateSync } = await import('node:zlib');
    const raw = out.toString('latin1');
    const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((x) => {
      const b = Buffer.from(x[1]!, 'latin1');
      try { return inflateSync(b).toString('latin1'); } catch { return b.toString('latin1'); }
    }).join('\n');
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(streams.split(hex).length - 1).toBeGreaterThanOrEqual(2 * 2);
    expect(out.equals(source)).toBe(false);
    expect(await ctx.owner.auditLog.count({ where: { action: 'lesson.pdf_downloaded', resourceId: l.body.id, actorUserId: user.id } })).toBe(1);
  });
});

describe('Academy revenue reporting (category A) and payment reconciliation', () => {
  it('per-course gross, refunds, chargebacks, fees and net reconcile with the payment records; CSV is category A and audited; Finance only', async () => {
    const course = await ctx.owner.academyCourse.findUniqueOrThrow({ where: { id: courseId } });
    const r = await get(fin1, '/admin/reports/academy-revenue');
    expect([r.status, r.body.category, r.body.financial]).toEqual([200, 'A: COSMY Academy revenue (course fees)', true]);
    const row = r.body.rows.find((x: { course: string }) => x.course === course.slug);
    // Independent recomputation from the payment tables (synthetic, capture gateway).
    const enrolIds = (await ctx.owner.academyEnrollment.findMany({ where: { courseId }, select: { id: true } })).map((e) => e.id);
    const txns = await ctx.owner.coursePaymentTransaction.findMany({ where: { enrollmentId: { in: enrolIds }, status: { notIn: ['authorized', 'failed'] } } });
    const refunds = await ctx.owner.coursePaymentRefund.findMany({ where: { status: 'processed', transactionId: { in: txns.map((x) => x.id) } } });
    const lost = await ctx.owner.coursePaymentStatusEvent.findMany({ where: { subject: 'transaction', fromStatus: 'disputed', toStatus: 'refunded', subjectId: { in: txns.map((x) => x.id) } } });
    const gross = txns.reduce((a, x) => a + x.amountPaise, 0n);
    const refunded = refunds.reduce((a, x) => a + x.amountPaise, 0n);
    const cb = lost.reduce((a, e) => a + txns.find((x) => x.id === e.subjectId)!.amountPaise, 0n);
    const fees = txns.reduce((a, x) => a + (x.gatewayFeePaise ?? 0n) + (x.gatewayTaxPaise ?? 0n), 0n);
    expect([Number(row.payments), BigInt(row.gross_paise), BigInt(row.refunded_paise), BigInt(row.chargeback_lost_paise), BigInt(row.gateway_fees_paise)])
      .toEqual([txns.length, gross, refunded, cb, fees]);
    expect(refunded > 0n && cb > 0n).toBe(true); // the refund and the lost chargeback above are both counted
    expect(BigInt(row.net_paise)).toBe(gross - refunded - cb - fees);
    const total = r.body.rows.at(-1);
    expect(total.course).toBe('TOTAL');
    expect(BigInt(total.net_paise)).toBe(BigInt(total.gross_paise) - BigInt(total.refunded_paise) - BigInt(total.chargeback_lost_paise) - BigInt(total.gateway_fees_paise));
    expect(r.body.notes.join(' ')).toMatch(/never commission or deal settlement/);
    // A period before any payment is empty but for the total.
    expect((await get(fin1, '/admin/reports/academy-revenue?from=2020-01-01&to=2020-01-31')).body.rows).toEqual([expect.objectContaining({ course: 'TOTAL', gross_paise: '0' })]);
    // Access: Finance and Super Admin; the Academy Admin cannot read revenue.
    expect((await get(admin, '/admin/reports/academy-revenue')).status).toBe(403);
    expect((await get(sa, '/admin/reports/academy-revenue')).status).toBe(200);
    const csv = await get(fin1, '/admin/reports/academy-revenue.csv');
    expect([csv.status, String(csv.text).split('\n')[1]]).toEqual([200, '# Category: A: COSMY Academy revenue (course fees)']);
    expect(String(csv.text)).toContain(course.slug);
    expect(await ctx.owner.auditLog.count({ where: { action: 'report.exported', resourceId: 'academy-revenue', actorUserId: fin1.userId } })).toBe(1);
  });

  it('reconciliation holds for the payments above, and detects paid access without a verified payment', async () => {
    const check = async () => Object.fromEntries((await get(fin1, '/admin/reports/academy-reconciliation')).body.rows
      .map((x: { check: string; count: number; ok: string | boolean }) => [x.check.split(':')[0], x]));
    let c = await check();
    expect([c['Refund ledger'].ok, c['Access only with verified payment'].ok, c['Paid orders without a captured transaction'].ok]).toEqual(['true', 'true', 'true']);
    // Simulate a defect that bypassed the services (owner connection): a paid enrollment activated with no captured payment.
    const s = await newUser(ctx, 'acrecon');
    const co = await post(s, `/academy/courses/${courseId}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    await ctx.owner.academyEnrollment.update({ where: { id: co.body.enrollment_id }, data: { status: 'active' } });
    c = await check();
    expect([c['Access only with verified payment'].ok, Number(c['Access only with verified payment'].count)]).toEqual(['false', 1]);
    await ctx.owner.academyEnrollment.update({ where: { id: co.body.enrollment_id }, data: { status: 'cancelled', cancelledAt: new Date() } }); // undo the simulated defect
    expect((await check())['Access only with verified payment'].ok).toBe('true');
  });
});

describe('Academy authoring: editing, ordering, question replacement, publication controls (DEC-RB-AUTH-1)', () => {
  const patch = (s: { token: string }, path: string, body: object) => http(ctx).patch(`${API}${path}`).set(bearer(s)).send(body);
  const opts = [{ id: 'a', text: 'Right' }, { id: 'b', text: 'Wrong' }, { id: 'c', text: 'Also wrong' }];

  it('course → modules/lessons reordered and edited → publish/unpublish → enrolment → served questions are replaced, never edited → archive freezes it', async () => {
    const c = await post(admin, '/admin/academy/courses', { slug: `authoring-${Date.now()}`, title: 'Synthetic Authoring Course', price_paise: '0' });
    const id = c.body.id as string;
    const m1 = (await post(admin, `/admin/academy/courses/${id}/modules`, { title: 'Module one' })).body.id as string;
    const m2 = (await post(admin, `/admin/academy/courses/${id}/modules`, { title: 'Module two' })).body.id as string;
    const l1 = (await post(admin, `/admin/academy/modules/${m1}/lessons`, { title: 'Lesson one', type: 'text', body: 'First synthetic lesson.', est_minutes: 2 })).body.id as string;
    const l2 = (await post(admin, `/admin/academy/modules/${m1}/lessons`, { title: 'Lesson two', type: 'text', body: 'Second synthetic lesson.', est_minutes: 2 })).body.id as string;
    await post(admin, `/admin/academy/modules/${m2}/lessons`, { title: 'Lesson three', type: 'text', body: 'Third synthetic lesson.', est_minutes: 2 });
    const quiz = (await post(admin, `/admin/academy/courses/${id}/quizzes`, { title: 'Final', is_final: true, questions_per_attempt: 2, time_limit_min: 10 })).body.id as string;
    for (let i = 1; i <= 3; i++) await post(admin, `/admin/academy/quizzes/${quiz}/questions`, { stem: `Authoring question ${i}?`, options: opts, correct_option_ids: ['a'] });

    // Ordering: modules and lessons swap with their neighbour; the edges refuse.
    expect((await post(admin, `/admin/academy/modules/${m1}/move`, { direction: 'up' })).body.error.code).toBe('ALREADY_AT_EDGE');
    expect((await post(admin, `/admin/academy/modules/${m2}/move`, { direction: 'up' })).body.position).toBe(1);
    expect((await post(admin, `/admin/academy/lessons/${l2}/move`, { direction: 'up' })).body.position).toBe(1);
    let d = (await get(admin, `/admin/academy/courses/${id}`)).body;
    expect(d.modules.map((m: { title: string }) => m.title)).toEqual(['Module two', 'Module one']);
    expect(d.modules[1].lessons.map((l: { id: string }) => l.id)).toEqual([l2, l1]);
    // Public outline follows the same order once published (checked below).

    // Edits: text is sanitized; a module is renamed; the assessment shape may change while nobody has attempted it.
    expect((await patch(admin, `/admin/academy/courses/${id}`, { title: 'Synthetic Authoring Course (rev)', summary: '<b>Plain</b> summary' })).status).toBe(200);
    expect((await patch(admin, `/admin/academy/lessons/${l1}`, { body: '<img src=x onerror=alert(1)>Revised text.', est_minutes: 3 })).status).toBe(200);
    expect((await patch(admin, `/admin/academy/lessons/${l1}`, { file_id: crypto.randomUUID() })).body.error.code).toBe('VALIDATION_ERROR'); // a text lesson has no file
    expect((await patch(admin, `/admin/academy/modules/${m1}`, { title: 'Module one (rev)' })).status).toBe(200);
    expect((await patch(admin, `/admin/academy/quizzes/${quiz}`, { time_limit_min: 12 })).status).toBe(200);
    expect((await patch(admin, `/admin/academy/courses/${id}`, {})).status).toBe(400);
    const course = await ctx.owner.academyCourse.findUniqueOrThrow({ where: { id } });
    expect([course.summary, (await ctx.owner.academyLesson.findUniqueOrThrow({ where: { id: l1 } })).bodySanitized]).toEqual(['Plain summary', 'Revised text.']);
    // Only academy:manage may author.
    expect((await get(fin1, `/admin/academy/courses/${id}`)).status).toBe(403);
    expect((await patch(fin1, `/admin/academy/courses/${id}`, { title: 'Hijacked title' })).status).toBe(403);

    // Publication controls: publish → unpublish (nobody enrolled) → publish.
    expect((await post(admin, `/admin/academy/courses/${id}/publish`)).body.status).toBe('published');
    expect((await post(admin, `/admin/academy/courses/${id}/unpublish`)).body.status).toBe('draft');
    expect((await post(admin, `/admin/academy/courses/${id}/publish`)).body.status).toBe('published');
    const slug = course.slug;
    expect((await get(null, `/academy/courses/${slug}`)).body.outline.map((m: { title: string }) => m.title)).toEqual(['Module two', 'Module one (rev)']);
    // A published assessment keeps enough active questions to serve an attempt.
    const qs = await ctx.owner.academyQuestion.findMany({ where: { quizId: quiz }, orderBy: { createdAt: 'asc' } });
    expect((await post(admin, `/admin/academy/questions/${qs[2]!.id}/deactivate`)).status).toBe(200);
    expect((await post(admin, `/admin/academy/questions/${qs[1]!.id}/deactivate`)).body.error.code).toBe('BANK_BELOW_MINIMUM');
    expect((await post(admin, `/admin/academy/questions/${qs[2]!.id}/reactivate`)).body.active).toBe(true);

    // A learner enrolls (free) and starts the assessment: the served questions are now part of a scored record.
    const s = await newUser(ctx, 'acauthor');
    const co = await post(s, `/academy/courses/${id}/checkout`, { course_terms_version_id: terms.course, refund_policy_version_id: terms.refund });
    expect([co.status, co.body.status]).toEqual([200, 'active']);
    expect((await post(admin, `/admin/academy/courses/${id}/unpublish`)).body.error.code).toBe('ENROLLMENTS_EXIST');
    expect((await patch(admin, `/admin/academy/courses/${id}`, { gst_mode: 'exempt' })).body.error.code).toBe('ENROLLMENTS_EXIST');
    expect((await patch(admin, `/admin/academy/lessons/${l1}`, { required: false })).body.error.code).toBe('ENROLLMENTS_EXIST');
    const att = await post(s, `/academy/quizzes/${quiz}/attempts`);
    expect(att.status).toBe(201);
    const served = att.body.questions.map((q: { id: string }) => q.id) as string[];
    const unserved = qs.map((q) => q.id).find((x) => !served.includes(x))!;
    expect((await patch(admin, `/admin/academy/questions/${served[0]}`, { stem: 'Changed?', options: opts, correct_option_ids: ['b'] })).body.error.code).toBe('QUESTION_IN_USE');
    expect((await patch(admin, `/admin/academy/quizzes/${quiz}`, { questions_per_attempt: 3 })).body.error.code).toBe('ASSESSMENT_IN_USE');
    expect((await patch(admin, `/admin/academy/courses/${id}`, { pass_mark_pct: 10 })).body.error.code).toBe('ASSESSMENT_IN_USE');
    // The database refuses the same changes from the application role, even past the service.
    await expect(ctx.appDb.academyQuestion.update({ where: { id: served[0] }, data: { correctOptionIds: ['b'] } })).rejects.toThrow(/ACADEMY_GUARD/);
    await expect(ctx.appDb.academyQuiz.update({ where: { id: quiz }, data: { questionsPerAttempt: 1 } })).rejects.toThrow(/ACADEMY_GUARD/);
    await expect(ctx.appDb.academyLesson.delete({ where: { id: l2 } })).rejects.toThrow(/ACADEMY_GUARD/);
    await expect(ctx.appDb.academyQuestion.delete({ where: { id: unserved } })).rejects.toThrow(/ACADEMY_GUARD/);
    // An unserved question is still edited in place.
    expect((await patch(admin, `/admin/academy/questions/${unserved}`, { stem: 'Authoring question, revised?', options: opts, correct_option_ids: ['a'] })).status).toBe(200);

    // Replace a served question with a different key: the open attempt is still scored on the key it was served with.
    const rep = await post(admin, `/admin/academy/questions/${served[0]}/replace`, { stem: 'Corrected question?', options: opts, correct_option_ids: ['b'] });
    expect([rep.status, rep.body.replaces_question_id]).toEqual([201, served[0]]);
    expect((await post(admin, `/admin/academy/questions/${served[0]}/replace`, { stem: 'Again?', options: opts, correct_option_ids: ['a'] })).body.error.code).toBe('ALREADY_REPLACED');
    expect((await post(admin, `/admin/academy/questions/${served[0]}/reactivate`)).body.error.code).toBe('ALREADY_REPLACED');
    const sub = await post(s, `/academy/attempts/${att.body.attempt_id}/submit`, { answers: Object.fromEntries(served.map((q) => [q, ['a']])) });
    expect([sub.body.score_pct, sub.body.passed]).toEqual(['100.00', true]);
    d = (await get(admin, `/admin/academy/courses/${id}`)).body;
    const fin = d.quizzes[0];
    expect(fin.questions.find((q: { id: string }) => q.id === served[0])).toMatchObject({ active: false, served: true });
    expect(fin.questions.find((q: { id: string }) => q.id === rep.body.id)).toMatchObject({ active: true, served: false, replaces_question_id: served[0], correct_option_ids: ['b'] });
    expect(await ctx.owner.auditLog.count({ where: { action: { in: ['course.updated', 'course.module_moved', 'course.lesson_moved', 'course.unpublished', 'question.replaced', 'question.updated'] } } }))
      .toBeGreaterThanOrEqual(6);

    // Archive freezes the course: no edits, no new content.
    expect((await post(admin, `/admin/academy/courses/${id}/archive`)).body.status).toBe('archived');
    expect((await patch(admin, `/admin/academy/courses/${id}`, { title: 'After archive' })).body.error.code).toBe('COURSE_ARCHIVED');
    expect((await post(admin, `/admin/academy/courses/${id}/modules`, { title: 'Late module' })).body.error.code).toBe('COURSE_ARCHIVED');
    expect((await post(admin, `/admin/academy/lessons/${l1}/move`, { direction: 'down' })).body.error.code).toBe('COURSE_ARCHIVED');
  });
});

describe('Settlement-report import (§8.4 item 5, P1): reconciliation only', () => {
  it('matches captured payments and processed refunds, flags the rest, refuses the same file twice, changes nothing, Finance only', async () => {
    const enrolIds = (await ctx.owner.academyEnrollment.findMany({ where: { courseId }, select: { id: true } })).map((e) => e.id);
    const txns = await ctx.owner.coursePaymentTransaction.findMany({ where: { enrollmentId: { in: enrolIds }, status: { in: ['captured', 'partially_refunded', 'refunded'] } } });
    const refund = await ctx.owner.coursePaymentRefund.findFirstOrThrow({ where: { status: 'processed', transactionId: { in: txns.map((x) => x.id) } } });
    const header = 'entity_id,type,debit,credit,amount,currency,fee,tax,settled_at,settlement_id,description';
    const csv = [header,
      ...txns.map((x) => `${x.gatewayPaymentId},payment,0,${x.amountPaise},${x.amountPaise},INR,${x.gatewayFeePaise ?? 0},${x.gatewayTaxPaise ?? 0},1796000000,setl_SYN1,"Synthetic, quoted"`),
      `${refund.gatewayRefundId},refund,${refund.amountPaise},0,${refund.amountPaise},INR,0,0,1796000000,setl_SYN1,refund`,
      `pay_UNKNOWN_SYN,payment,0,100,100,INR,0,0,1796000000,setl_SYN1,unknown`,
      `${txns[0]!.gatewayPaymentId},payment,0,1,1,INR,0,0,1796000000,setl_SYN1,wrong amount`,
      `adj_SYN,adjustment,0,5,5,INR,0,0,1796000000,setl_SYN1,adjustment`].join('\n');
    const before = await ctx.owner.coursePaymentTransaction.findMany({ where: { id: { in: txns.map((x) => x.id) } } });
    expect((await post(admin, '/admin/academy/settlements/import', { filename: 'synthetic-recon.csv', csv })).status).toBe(403); // Academy Admin
    const r = await post(fin1, '/admin/academy/settlements/import', { filename: 'synthetic-recon.csv', csv });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect([r.body.lines, r.body.matched, r.body.mismatched]).toEqual([txns.length + 4, txns.length + 1, 2]);
    expect(r.body.mismatches.map((m: { status: string }) => m.status).sort()).toEqual(['amount_mismatch', 'unknown_entity']);
    expect((await post(fin1, '/admin/academy/settlements/import', { filename: 'again.csv', csv })).body.error.code).toBe('ALREADY_IMPORTED');
    expect((await post(fin1, '/admin/academy/settlements/import', { filename: 'bad.csv', csv: 'id,amount\nx,1' })).status).toBe(400);
    // Nothing on the payment records changed.
    expect(await ctx.owner.coursePaymentTransaction.findMany({ where: { id: { in: txns.map((x) => x.id) } } })).toEqual(before);
    expect((await get(fin1, `/admin/academy/settlements/${r.body.import_id}/exceptions`)).body).toHaveLength(2);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'academy_settlement_mismatch', resourceId: r.body.import_id } })).toBe(1);
    await expect(ctx.appDb.academySettlementLine.deleteMany({ where: { importId: r.body.import_id } })).rejects.toThrow();
    const recon = (await get(fin1, '/admin/reports/academy-reconciliation')).body.rows as { check: string; count: number }[];
    expect(Number(recon.find((x) => x.check.startsWith('Settlement report lines'))!.count)).toBeGreaterThanOrEqual(2);
  });
});


describe('Phase 8: Academy staff actions the console exposes', () => {
  /** A student who has completed the course and holds a valid certificate (same path as the learning test above). */
  async function certifiedStudent(prefix: string) {
    const st = await paidStudent(prefix);
    const lessons = await ctx.owner.academyLesson.findMany({ where: { module: { courseId } } });
    for (const l of lessons) await get(st.s, `/academy/lessons/${l.id}`);
    await ctx.owner.academyLessonProgress.updateMany({ where: { enrollmentId: st.enrollmentId }, data: { firstOpenedAt: new Date(Date.now() - 10 * 60_000) } }); // reading time
    for (const l of lessons) expect((await post(st.s, `/academy/lessons/${l.id}/progress`, { complete: true })).body.completed).toBe(true);
    const a = await post(st.s, `/academy/quizzes/${quizId}/attempts`);
    const right = Object.fromEntries(a.body.questions.map((q: { id: string }) => [q.id, ['a']]));
    expect((await post(st.s, `/academy/attempts/${a.body.attempt_id}/submit`, { answers: right })).body.passed).toBe(true);
    const cert = await ctx.owner.academyCertificate.findUniqueOrThrow({ where: { enrollmentId: st.enrollmentId } });
    return { ...st, lessons, cert };
  }
  const status = async (id: string) => (await ctx.owner.academyEnrollment.findUniqueOrThrow({ where: { id } })).status;

  it('suspend and reinstate an enrollment (certificate follows), reset a lesson, suspend and reinstate a certificate, revoke through maker-checker', async () => {
    const { enrollmentId, lessons, cert } = await certifiedStudent('acp8adm');
    const why = { reason: 'Synthetic: console check' };
    expect((await post(admin, `/admin/academy/enrollments/${enrollmentId}/suspend`, why)).body).toEqual({ id: enrollmentId, status: 'suspended' });
    expect((await ctx.owner.academyCertificate.findUniqueOrThrow({ where: { id: cert.id } })).status).toBe('suspended');
    expect((await post(admin, `/admin/academy/certificates/${cert.id}/reinstate`, why)).body.error.code).toBe('ENROLLMENT_SUSPENDED');
    expect((await post(admin, `/admin/academy/enrollments/${enrollmentId}/reinstate`, why)).body).toEqual({ id: enrollmentId, status: 'reinstated' });
    expect([await status(enrollmentId), (await ctx.owner.academyCertificate.findUniqueOrThrow({ where: { id: cert.id } })).status]).toEqual(['completed', 'valid']);
    expect((await post(admin, `/admin/academy/enrollments/${enrollmentId}/reinstate`, why)).status).toBe(409); // not suspended

    expect((await post(admin, `/admin/academy/enrollments/${enrollmentId}/reset-progress`, { lesson_id: lessons[0]!.id, ...why })).body).toEqual({ ok: true });
    const pr = await ctx.owner.academyLessonProgress.findFirstOrThrow({ where: { enrollmentId, lessonId: lessons[0]!.id } });
    expect([pr.completedAt, pr.resetAt !== null]).toEqual([null, true]);

    expect((await post(admin, `/admin/academy/certificates/${cert.id}/suspend`, why)).body).toEqual({ id: cert.id, status: 'suspended' });
    expect((await get(null, `/public/certificates/verify/${cert.verificationCode}`)).body.status).not.toBe('Valid');
    expect((await post(admin, `/admin/academy/certificates/${cert.id}/reinstate`, why)).body).toEqual({ id: cert.id, status: 'valid' });
    expect((await post(fin1, `/admin/academy/certificates/${cert.id}/suspend`, why)).status).toBe(403); // Finance has no certificate permission

    const rv = await post(admin, `/admin/academy/enrollments/${enrollmentId}/revoke`, { reason: 'Synthetic: policy breach found' });
    expect(rv.status).toBe(202);
    expect((await approve(rv.body.id, admin)).status).not.toBe(200); // never the maker
    expect((await approve(rv.body.id, sa)).status).toBe(200);
    expect([await status(enrollmentId), (await ctx.owner.academyCertificate.findUniqueOrThrow({ where: { id: cert.id } })).status]).toEqual(['revoked', 'revoked']);
  });

  it('Finance reconciles one order with the gateway, retries an approved refund, and cancels an approved refund (access restored)', async () => {
    const one = await paidStudent('acp8rec');
    const rec = await post(fin1, `/admin/academy/payments/${one.orderId}/reconcile`);
    expect([rec.status, rec.body.order_id, rec.body.payments]).toEqual([200, one.orderId, 1]);
    expect((await post(admin, `/admin/academy/payments/${one.orderId}/reconcile`)).status).toBe(403);

    const r1 = await post(fin1, '/admin/academy/refunds', { transaction_id: one.txn.id, kind: 'full', amount_paise: one.txn.amountPaise.toString(),
      reason_code: 'before_access', reason: 'Synthetic refund' });
    expect((await approve(r1.body.id, fin2)).status).toBe(200);
    const retry = await post(fin1, `/admin/academy/refunds/${r1.body.target_id}/retry`);
    expect(retry.body).toEqual({ refund_id: r1.body.target_id, status: 'processing' });

    const two = await paidStudent('acp8cxl');
    const r2 = await post(fin1, '/admin/academy/refunds', { transaction_id: two.txn.id, kind: 'full', amount_paise: two.txn.amountPaise.toString(),
      reason_code: 'before_access', reason: 'Synthetic refund' });
    expect((await approve(r2.body.id, fin2)).status).toBe(200);
    expect(await status(two.enrollmentId)).toBe('suspended');
    const cx = await post(fin1, `/admin/academy/refunds/${r2.body.target_id}/cancel`, { reason: 'Student withdrew the request (synthetic)' });
    expect(cx.status).toBe(202);
    expect((await approve(cx.body.id, fin2)).status).toBe(200);
    expect(await status(two.enrollmentId)).toBe('active');
    expect((await post(fin1, `/admin/academy/refunds/${r1.body.target_id}/cancel`, { reason: 'Too late (synthetic)' })).body.error.code).toBe('REFUND_NOT_CANCELLABLE');
  });
});