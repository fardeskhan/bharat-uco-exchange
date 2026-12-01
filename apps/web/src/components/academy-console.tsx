'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, formatRupees, parseRupees } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { AcademyCourseEditor } from './academy-course-editor';
import { Segmented } from './kit';
import { Alerts } from './ui';

// Academy administration (v3.2 §17 "Academy: courses / enrollments", "Payment reconciliation", "Refunds", "Certificates"). Content editing
// is single-step for the Academy Admin; price changes, terms versions, revocations and refunds are proposals that a checker approves.

interface Course { id: string; slug: string; title: string; status: string; price_paise: string; price_version: number; modules: number; lessons: number;
  quizzes: { id: string; title: string; is_final: boolean; questions_per_attempt: number; bank: number }[] }
interface Enrollment { id: string; student: string | null; course: string; status: string; price_paise: string; suspension_reason: string | null;
  certificate: { id: string; status: string; verificationCode: string } | null }
interface Order { id: string; amount_paise: string; gateway: string; status: string; created_at: string;
  transactions: { id: string; status: string; amount_paise: string; refunded_amount_paise: string; is_duplicate: boolean }[] }
interface Refund { id: string; kind: string; amount_paise: string; status: string; reason_code: string; created_at: string }

interface SettlementImportRow { id: string; filename: string; lines: number; matched: number; mismatched: number; settled_paise: string; fees_paise: string; imported_at: string }
interface SettlementException { line: number; type: string; entity_id: string; amount_paise: string; status: string; detail: string | null }

/** §8.4 item 5 (P1): Finance imports the gateway settlement report (CSV); lines are matched against payments and refunds. Read-only. */
function SettlementImport({ onDone, onError }: { onDone: (notice: string) => void; onError: (error: string) => void }) {
  const imports = useLoad(useCallback(() => api<SettlementImportRow[]>('/admin/academy/settlements'), []));
  const [exceptions, setExceptions] = useState<{ id: string; rows: SettlementException[] } | null>(null);
  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const file = new FormData(form).get('report');
    if (!(file instanceof File) || file.size === 0) { onError('Choose the settlement report CSV.'); return; }
    try {
      const r = await post('/admin/academy/settlements/import', { filename: file.name, csv: await file.text() }) as { lines: number; matched: number; mismatched: number };
      onDone(`Imported ${r.lines} lines: ${r.matched} matched, ${r.mismatched} to review.`);
      form.reset();
      await imports.reload();
    } catch (err) { onError(errorMessage(err)); }
  }
  async function show(id: string) {
    try { setExceptions({ id, rows: await api<SettlementException[]>(`/admin/academy/settlements/${id}/exceptions`) }); } catch (err) { onError(errorMessage(err)); }
  }
  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">Settlement reports</h2>
      <p className="text-xs muted">Import the gateway&apos;s settlement reconciliation CSV. Each line is matched against captured payments and processed refunds; nothing is changed,
        and lines that do not match are flagged for review. The same file is imported once.</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={upload}>
        <input className="input" name="report" type="file" accept=".csv,text/csv" aria-label="Settlement report CSV" />
        <button className="btn btn-sm">Import</button>
      </form>
      {(imports.data ?? []).length > 0 && <div className="overflow-x-auto"><table className="table">
        <thead><tr><th>Imported</th><th>File</th><th>Lines</th><th>Matched</th><th>To review</th><th>Settled</th><th>Fees</th><th /></tr></thead>
        <tbody>{(imports.data ?? []).map((i) => (
          <tr key={i.id}><td>{formatDateTime(i.imported_at)}</td><td>{i.filename}</td><td>{i.lines}</td><td>{i.matched}</td>
            <td>{i.mismatched > 0 ? <span className="badge badge-amber">{i.mismatched}</span> : 0}</td><td>{formatRupees(i.settled_paise)}</td><td>{formatRupees(i.fees_paise)}</td>
            <td>{i.mismatched > 0 && <button className="btn btn-secondary btn-sm" onClick={() => void show(i.id)}>Exceptions</button>}</td></tr>))}</tbody>
      </table></div>}
      {exceptions && <div className="overflow-x-auto"><table className="table">
        <thead><tr><th>Line</th><th>Type</th><th>Gateway id</th><th>Amount</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>{exceptions.rows.map((x) => <tr key={x.line}><td>{x.line}</td><td>{x.type}</td><td className="text-xs">{x.entity_id}</td><td>{formatRupees(x.amount_paise)}</td>
          <td><span className="badge">{x.status.replace(/_/g, ' ')}</span></td><td className="text-xs">{x.detail ?? ''}</td></tr>)}</tbody>
      </table></div>}
    </section>
  );
}

const VIEWS = ['Courses', 'Enrollments', 'Payments', 'Refunds'] as const;
type View = (typeof VIEWS)[number];
const post = (p: string, body: unknown = {}) => api<Record<string, unknown>>(p, { method: 'POST', body: JSON.stringify(body) });

export function AcademyConsole({ roles }: { roles: string[] }) {
  const canContent = roles.includes('academy_admin');
  const canEnrol = roles.some((r) => ['academy_admin', 'compliance'].includes(r));
  const canMoney = roles.includes('finance');
  const [view, setView] = useState<View>(canContent ? 'Courses' : canEnrol ? 'Enrollments' : 'Payments');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [editId, setEditId] = useState<string | null>(null);
  const courses = useLoad(useCallback(() => (canContent ? api<Course[]>('/admin/academy/courses') : Promise.resolve([] as Course[])), [canContent]));
  const enrollments = useLoad(useCallback(() => (canEnrol ? api<Enrollment[]>('/admin/academy/enrollments') : Promise.resolve([] as Enrollment[])), [canEnrol]));
  const orders = useLoad(useCallback(() => (canMoney ? api<Order[]>('/admin/academy/payments') : Promise.resolve([] as Order[])), [canMoney]));
  const refunds = useLoad(useCallback(() => (canMoney ? api<Refund[]>('/admin/academy/refunds') : Promise.resolve([] as Refund[])), [canMoney]));
  const ask = (q: string, min = 5) => { const a = window.prompt(q)?.trim() ?? ''; return a.length >= min ? a : ''; };
  const proposed = 'Proposed — it executes when a checker approves it in Approvals.';

  async function act(fn: () => Promise<unknown>, done: string) {
    setMsg({});
    try { await fn(); setMsg({ notice: done }); await Promise.all([courses.reload(), enrollments.reload(), orders.reload(), refunds.reload()]); }
    catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  function createCourse(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void act(async () => {
      await post('/admin/academy/courses', { slug: String(f.get('slug')).trim(), title: String(f.get('title')).trim(), summary: String(f.get('summary') ?? '').trim(),
        price_paise: parseRupees(String(f.get('price'))) });
      form.reset();
    }, 'Draft course created. Add modules, lessons and a final assessment, then publish.');
  }

  return (
    <div className="space-y-6">
      <Segmented label="Academy view" options={VIEWS} value={view} onChange={setView} />
      <Alerts error={msg.error ?? courses.error ?? enrollments.error ?? orders.error ?? refunds.error} notice={msg.notice} />

      {view === 'Courses' && (canContent ? (<>
        <form className="card grid gap-2 sm:grid-cols-2" onSubmit={createCourse}>
          <h2 className="font-semibold sm:col-span-2">New course (draft)</h2>
          <input className="input" name="title" required minLength={3} placeholder="Title" aria-label="Title" />
          <input className="input" name="slug" required pattern="[a-z0-9][a-z0-9-]{2,79}" placeholder="url-slug" aria-label="Slug" />
          <input className="input" name="price" required inputMode="decimal" placeholder="Price (₹, 0 for free)" aria-label="Price" />
          <input className="input" name="summary" placeholder="Summary" aria-label="Summary" />
          <button className="btn sm:col-span-2">Create draft</button>
        </form>
        {editId && <AcademyCourseEditor key={editId} courseId={editId} onClose={() => setEditId(null)} onChanged={() => void courses.reload()} />}
        <section className="card card-flush"><div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Course</th><th>Price</th><th>Content</th><th>Status</th><th /></tr></thead>
          <tbody>{(courses.data ?? []).map((c) => (
            <tr key={c.id}>
              <td className="font-semibold">{c.title}<div className="text-xs muted">{c.slug}</div></td>
              <td>{formatRupees(c.price_paise)}<div className="text-xs muted">v{c.price_version}</div></td>
              <td className="text-sm">{c.modules} modules · {c.lessons} lessons<div className="text-xs muted">{c.quizzes.map((q) => `${q.title}${q.is_final ? ' (final)' : ''}: ${q.bank} questions`).join('; ')}</div></td>
              <td><span className="badge">{c.status}</span></td>
              <td className="space-x-1 whitespace-nowrap">
                <button className="btn btn-sm" onClick={() => { setEditId(c.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Edit</button>
                <button className="btn btn-secondary btn-sm" onClick={() => { const t = ask('Module title', 1); if (t) void act(() => post(`/admin/academy/courses/${c.id}/modules`, { title: t }), 'Module added.'); }}>+ Module</button>
                <button className="btn btn-secondary btn-sm" onClick={() => { const n = Number(window.prompt('Questions per attempt', '10')); if (n > 0) void act(() => post(`/admin/academy/courses/${c.id}/quizzes`, { title: 'Final assessment', is_final: true, questions_per_attempt: n, time_limit_min: 30 }), 'Final assessment added.'); }}>+ Final</button>
                {c.status === 'draft' && <button className="btn btn-sm" onClick={() => act(() => post(`/admin/academy/courses/${c.id}/publish`), 'Published.')}>Publish</button>}
                <button className="btn btn-secondary btn-sm" onClick={() => { const p = window.prompt('New price (₹)'); const r = ask('Reason'); if (p && r) void act(() => post(`/admin/academy/courses/${c.id}/price`, { price_paise: parseRupees(p), reason: r }), proposed); }}>Price…</button>
              </td>
            </tr>))}</tbody>
        </table></div></section>
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Terms and refund policy</h2>
          <p className="muted">A new version is a proposal (Finance or Super Admin approves). Without a counsel reference it is published unapproved, and checkout stays closed (§8.4).</p>
          <button className="btn btn-secondary btn-sm" onClick={() => {
            const kind = window.prompt('course_terms or refund_policy', 'course_terms')?.trim() as 'course_terms' | 'refund_policy';
            const body = ask('Full text (at least 20 characters)', 20); const ref = window.prompt('Counsel approval reference (leave empty if not yet approved)')?.trim() || null;
            const r = ask('Reason'); if (kind && body && r) void act(() => post('/admin/academy/terms-versions', { course_id: null, kind, body, counsel_ref: ref, reason: r }), proposed);
          }}>Propose a new version…</button>
        </section>
      </>) : <p className="card muted">Course editing is for the Academy Admin.</p>)}

      {view === 'Enrollments' && (
        <section className="card card-flush"><div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Student</th><th>Course</th><th>Status</th><th>Certificate</th><th /></tr></thead>
          <tbody>{(enrollments.data ?? []).map((e) => (
            <tr key={e.id}>
              <td>{e.student ?? '—'}</td><td>{e.course}</td>
              <td><span className="badge">{e.status}</span>{e.suspension_reason && <div className="text-xs muted">{e.suspension_reason}</div>}</td>
              <td>{e.certificate ? `${e.certificate.verificationCode} · ${e.certificate.status}` : '—'}</td>
              <td className="space-x-1 whitespace-nowrap">
                {['active', 'completed'].includes(e.status) && <button className="btn btn-secondary btn-sm" onClick={() => { const r = ask('Suspension reason'); if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/suspend`, { reason: r }), 'Suspended.'); }}>Suspend</button>}
                {e.status === 'suspended' && <button className="btn btn-sm" onClick={() => { const r = ask('Reinstatement reason'); if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/reinstate`, { reason: r }), 'Reinstated.'); }}>Reinstate</button>}
                {['active', 'completed', 'suspended'].includes(e.status) && <button className="btn btn-secondary btn-sm" onClick={() => { const r = ask('Revocation reason (fraud or breach)'); if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/revoke`, { reason: r }), proposed); }}>Revoke…</button>}
              </td>
            </tr>))}</tbody>
        </table></div></section>)}

      {view === 'Payments' && canMoney && <SettlementImport onDone={(n) => setMsg({ notice: n })} onError={(err) => setMsg({ error: err })} />}
      {view === 'Payments' && (canMoney ? (
        <section className="card card-flush"><div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Created</th><th>Amount</th><th>Gateway</th><th>Status</th><th>Payments</th><th /></tr></thead>
          <tbody>{(orders.data ?? []).map((o) => (
            <tr key={o.id}>
              <td>{formatDateTime(o.created_at)}</td><td>{formatRupees(o.amount_paise)}</td><td>{o.gateway}</td><td><span className="badge">{o.status}</span></td>
              <td className="text-xs">{o.transactions.map((t) => `${t.status} ${formatRupees(t.amount_paise)}${t.is_duplicate ? ' (duplicate)' : ''}`).join('; ') || '—'}</td>
              <td className="space-x-1 whitespace-nowrap">
                <button className="btn btn-secondary btn-sm" onClick={() => act(() => post(`/admin/academy/payments/${o.id}/reconcile`), 'Re-fetched from the gateway.')}>Re-fetch</button>
                {o.transactions.filter((t) => ['captured', 'partially_refunded'].includes(t.status)).map((t) => (
                  <button key={t.id} className="btn btn-secondary btn-sm" onClick={() => {
                    const kind = window.prompt('full or partial', 'full')?.trim() as 'full' | 'partial'; const amt = window.prompt('Refund amount (₹)');
                    const r = ask('Reason'); if (kind && amt && r) void act(() => post('/admin/academy/refunds', { transaction_id: t.id, kind, amount_paise: parseRupees(amt), reason_code: 'policy', reason: r }), proposed);
                  }}>Refund…</button>))}
              </td>
            </tr>))}</tbody>
        </table></div></section>) : <p className="card muted">Payments are for Finance.</p>)}

      {view === 'Refunds' && (canMoney ? (
        <section className="card card-flush"><div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Requested</th><th>Kind</th><th>Amount</th><th>Reason</th><th>Status</th><th /></tr></thead>
          <tbody>{(refunds.data ?? []).map((r) => (
            <tr key={r.id}>
              <td>{formatDateTime(r.created_at)}</td><td>{r.kind}</td><td>{formatRupees(r.amount_paise)}</td><td>{r.reason_code}</td><td><span className="badge">{r.status}</span></td>
              <td className="space-x-1 whitespace-nowrap">
                {r.status === 'failed' && <button className="btn btn-sm" onClick={() => act(() => post(`/admin/academy/refunds/${r.id}/retry`), 'Sent to the gateway again.')}>Retry</button>}
                {['approved', 'failed'].includes(r.status) && <button className="btn btn-secondary btn-sm" onClick={() => { const x = ask('Cancellation reason'); if (x) void act(() => post(`/admin/academy/refunds/${r.id}/cancel`, { reason: x }), proposed); }}>Cancel…</button>}
              </td>
            </tr>))}</tbody>
        </table></div></section>) : <p className="card muted">Refunds are for Finance.</p>)}
    </div>
  );
}
