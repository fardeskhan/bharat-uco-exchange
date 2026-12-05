'use client';
import { useCallback, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api, ApiError, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatRupees } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { Alerts } from '@/components/ui';

// Course page and checkout (v3.2 §7, §8.4, §13.4). The price comes from the server; the student accepts the current, counsel-approved
// terms and refund policy (no pre-ticked box); a paid course opens the gateway checkout and access starts only after the server
// verifies the payment (signature + fetch). Card or bank details never touch Bharat UCO Exchange.

interface Lesson { id: string; title: string; type: string; est_minutes: number }
interface Course { id: string; slug: string; title: string; summary: string; syllabus: string; price_paise: string; gst_mode: string; wording: string;
  outline: { id: string; title: string; lessons: Lesson[] }[]; terms: { id: string; version: number; body: string; counsel_approved: boolean } | null;
  refund_policy: { id: string; version: number; body: string; counsel_approved: boolean } | null }
interface Checkout { enrollment_id: string; status: string; payment: null | { gateway: string; gateway_order_id: string; key_id: string; amount_paise: string; currency: string } }

declare global { interface Window { Razorpay?: new (o: Record<string, unknown>) => { open: () => void } } }

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = Object.assign(document.createElement('script'), { src, async: true, onload: () => resolve(), onerror: () => reject(new Error('Could not load the payment window.')) });
    document.body.appendChild(s);
  });
}

export default function CoursePage() {
  const { slug } = useParams<{ slug: string }>();
  const router = useRouter();
  const c = useLoad(useCallback(() => api<Course>(`/academy/courses/${slug}`), [slug]));
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  // Paid checkout fails closed (§8.4): when the gateway is not activated or cannot be reached, nothing is charged and access does not start.
  const [payUnavailable, setPayUnavailable] = useState<string | null>(null);
  const course = c.data;

  async function enrol() {
    if (!course?.terms || !course.refund_policy) return;
    setBusy(true); setMsg({}); setPayUnavailable(null);
    try {
      const r = await api<Checkout>(`/academy/courses/${course.id}/checkout`, { method: 'POST', idempotencyKey: true,
        ...json({ course_terms_version_id: course.terms.id, refund_policy_version_id: course.refund_policy.id }) });
      if (!r.payment) { router.push(`/academy/learn/${r.enrollment_id}`); return; }
      if (r.payment.gateway !== 'razorpay') {
        setPayUnavailable('This environment uses a payment simulator, so online payment cannot be completed in the browser.');
        return;
      }
      await loadScript('https://checkout.razorpay.com/v1/checkout.js');
      new window.Razorpay!({ key: r.payment.key_id, order_id: r.payment.gateway_order_id, amount: Number(r.payment.amount_paise), currency: r.payment.currency,
        name: 'Bharat UCO Academy', description: course.title,
        handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          try {
            const v = await api<{ enrollment_status: string }>('/academy/payments/verify', { method: 'POST', idempotencyKey: true,
              ...json({ gateway_order_id: resp.razorpay_order_id, gateway_payment_id: resp.razorpay_payment_id, signature: resp.razorpay_signature }) });
            if (v.enrollment_status === 'active') router.push(`/academy/learn/${r.enrollment_id}`);
            else setMsg({ notice: 'Payment received; it is being checked. Your access starts once it is confirmed.' });
          } catch (e) { setMsg({ error: errorMessage(e) }); }
        } }).open();
    } catch (e) {
      if (e instanceof ApiError && ['PAYMENTS_UNAVAILABLE', 'GATEWAY_UNAVAILABLE'].includes(e.code)) setPayUnavailable(e.message);
      else setMsg({ error: errorMessage(e) });
    } finally { setBusy(false); }
  }

  if (!course) return <div className="space-y-4"><Alerts error={c.error} />{c.loading && <p className="muted">Loading…</p>}</div>;
  const approved = Boolean(course.terms?.counsel_approved && course.refund_policy?.counsel_approved);
  return (
    <div className="space-y-6">
      <div><h1 className="text-[26px] font-bold">{course.title}</h1><p className="mt-1 text-[15px] muted">{course.summary}</p></div>
      <Alerts error={msg.error} notice={msg.notice} />
      <section className="card space-y-3">
        <p className="text-xl font-bold">{BigInt(course.price_paise) === 0n ? 'Free' : formatRupees(course.price_paise)}
          {BigInt(course.price_paise) > 0n && <span className="ml-2 text-sm font-normal muted">total price, GST {course.gst_mode === 'exclusive' ? 'extra' : course.gst_mode}</span>}</p>
        {course.syllabus && <p className="whitespace-pre-wrap text-sm">{course.syllabus}</p>}
        <h2 className="font-semibold">Contents</h2>
        <ol className="list-decimal space-y-1 pl-5 text-sm">{course.outline.map((m) => (
          <li key={m.id}>{m.title}<ul className="list-disc pl-5 muted">{m.lessons.map((l) => <li key={l.id}>{l.title} · {l.est_minutes} min</li>)}</ul></li>))}</ol>
        <p className="text-xs muted">{course.wording}</p>
      </section>
      <section className="card space-y-3">
        <h2 className="font-semibold">Terms and refund policy</h2>
        {!course.terms || !course.refund_policy ? <p className="text-sm muted">Enrolment opens once the course terms and refund policy are published.</p> : (<>
          <details><summary className="cursor-pointer text-sm font-medium">Course terms (version {course.terms.version})</summary><p className="mt-2 whitespace-pre-wrap text-sm">{course.terms.body}</p></details>
          <details><summary className="cursor-pointer text-sm font-medium">Refund policy (version {course.refund_policy.version})</summary><p className="mt-2 whitespace-pre-wrap text-sm">{course.refund_policy.body}</p></details>
          {!approved && <p className="text-sm error">Enrolment opens once these are approved by counsel.</p>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            I have read and accept the course terms and the refund policy.</label>
          {payUnavailable && (
            <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Online payment is not available</p>
              <p className="mt-1">{payUnavailable}</p>
              <p className="mt-1">Nothing has been charged and your access has not started. Try again later.</p>
            </div>)}
          <button type="button" className="btn" disabled={!accepted || busy || !approved} onClick={enrol}>{BigInt(course.price_paise) === 0n ? 'Enrol' : 'Enrol and pay'}</button>
        </>)}
      </section>
    </div>
  );
}
