import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

