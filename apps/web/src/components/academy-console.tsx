'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, formatRupees, parseRupees, sentenceCase } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { AcademyCourseEditor } from './academy-course-editor';
import { Segmented } from './kit';
import { Alerts } from './ui';
import { Badge, StatusBadge, useConfirm, type FormField } from './ds';

// Academy administration (v3.2 §17 "Academy: courses / enrollments", "Payment reconciliation", "Refunds", "Certificates"). Content editing
// is single-step for the Academy Admin; price changes, terms versions, revocations, refunds and mismatch resolutions are proposals that a
// checker approves.

interface Course { id: string; slug: string; title: string; status: string; price_paise: string; price_version: number; modules: number; lessons: number;
  quizzes: { id: string; title: string; is_final: boolean; questions_per_attempt: number; bank: number }[] }
interface Enrollment { id: string; student: string | null; course_id?: string; course: string; status: string; price_paise: string; suspension_reason: string | null;
  certificate: { id: string; status: string; verificationCode: string } | null }
interface Order { id: string; amount_paise: string; gateway: string; status: string; created_at: string;
  transactions: { id: string; status: string; amount_paise: string; refunded_amount_paise: string; is_duplicate: boolean }[] }
interface Refund { id: string; kind: string; amount_paise: string; status: string; reason_code: string; created_at: string }
interface Certificate { id: string; enrollment_id: string; holder: string; course: string; code: string; status: string; issued_at: string; revoked_at: string | null }
interface CourseDetail { modules: { title: string; lessons: { id: string; title: string }[] }[]; quizzes: { id: string; title: string; is_final: boolean }[] }

interface SettlementImportRow { id: string; filename: string; lines: number; matched: number; mismatched: number; settled_paise: string; fees_paise: string; imported_at: string }
interface SettlementException { line: number; type: string; entity_id: string; amount_paise: string; status: string; detail: string | null }

const RUPEES = { inputMode: 'decimal', pattern: /^\d+(\.\d{1,2})?$/, patternMessage: 'Enter rupees, e.g. 2250 or 2250.50.' } as const;
const reasonField = (label = 'Reason'): FormField => ({ name: 'reason', label, kind: 'textarea', minLength: 5, maxLength: 1000 });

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
      {(imports.data ?? []).length > 0 && <div className="ds-table-wrap"><table className="table">
        <thead><tr><th>Imported</th><th>File</th><th>Lines</th><th>Matched</th><th>To review</th><th>Settled</th><th>Fees</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{(imports.data ?? []).map((i) => (
          <tr key={i.id}><td>{formatDateTime(i.imported_at)}</td><td>{i.filename}</td><td>{i.lines}</td><td>{i.matched}</td>
            <td>{i.mismatched > 0 ? <Badge tone="warning">{i.mismatched}</Badge> : 0}</td><td>{formatRupees(i.settled_paise)}</td><td>{formatRupees(i.fees_paise)}</td>
            <td>{i.mismatched > 0 && <button className="btn btn-secondary btn-sm" onClick={() => void show(i.id)}>Exceptions</button>}</td></tr>))}</tbody>
      </table></div>}
      {exceptions && <div className="ds-table-wrap"><table className="table">
        <thead><tr><th>Line</th><th>Type</th><th>Gateway id</th><th>Amount</th><th>Status</th><th>Detail</th></tr></thead>
        <tbody>{exceptions.rows.map((x) => <tr key={x.line}><td>{x.line}</td><td>{sentenceCase(x.type)}</td><td className="text-xs">{x.entity_id}</td><td>{formatRupees(x.amount_paise)}</td>
          <td><Badge tone="warning">{sentenceCase(x.status)}</Badge></td><td className="text-xs">{x.detail ?? ''}</td></tr>)}</tbody>
      </table></div>}
    </section>
  );
}

const VIEWS = ['Courses', 'Enrollments', 'Certificates', 'Payments', 'Refunds'] as const;
type View = (typeof VIEWS)[number];
const post = (p: string, body: unknown = {}) => api<Record<string, unknown>>(p, { method: 'POST', body: JSON.stringify(body) });
const ORDER_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = { created: 'neutral', attempted: 'info', paid: 'success',
  failed: 'danger', expired: 'neutral', mismatch_review: 'warning' };
const REFUND_TONE: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = { requested: 'info', approved: 'info', processing: 'info',
  processed: 'success', rejected: 'danger', failed: 'danger', cancelled: 'neutral' };

export function AcademyConsole({ roles }: { roles: string[] }) {
  const canContent = roles.includes('academy_admin');
  const canEnrol = roles.some((r) => ['academy_admin', 'compliance'].includes(r));
  const canMoney = roles.includes('finance');
  const [view, setView] = useState<View>(canContent ? 'Courses' : canEnrol ? 'Enrollments' : 'Payments');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [editId, setEditId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const courses = useLoad(useCallback(() => (canContent ? api<Course[]>('/admin/academy/courses') : Promise.resolve([] as Course[])), [canContent]));
  const enrollments = useLoad(useCallback(() => (canEnrol ? api<Enrollment[]>('/admin/academy/enrollments') : Promise.resolve([] as Enrollment[])), [canEnrol]));
  const certificates = useLoad(useCallback(() => (canEnrol && view === 'Certificates'
    ? api<Certificate[]>(`/admin/academy/certificates${code ? `?code=${encodeURIComponent(code)}` : ''}`) : Promise.resolve([] as Certificate[])), [canEnrol, view, code]));
  const orders = useLoad(useCallback(() => (canMoney ? api<Order[]>('/admin/academy/payments') : Promise.resolve([] as Order[])), [canMoney]));
  const refunds = useLoad(useCallback(() => (canMoney ? api<Refund[]>('/admin/academy/refunds') : Promise.resolve([] as Refund[])), [canMoney]));
  const { askForm, dialog: formDialog } = useConfirm();
  const ask1 = async (title: string, field: FormField, confirmLabel = 'Continue', tone?: 'danger') =>
    (await askForm({ title, fields: [field], confirmLabel, tone }))?.[field.name] ?? '';
  const proposed = 'Proposed — it executes when a checker approves it in Approvals.';

  async function act(fn: () => Promise<unknown>, done: string) {
    setMsg({});
    try { await fn(); setMsg({ notice: done }); await Promise.all([courses.reload(), enrollments.reload(), certificates.reload(), orders.reload(), refunds.reload()]); }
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

  async function proposeTerms() {
    const v = await askForm({ title: 'Propose a new terms version', confirmLabel: 'Propose version',
      description: 'Finance or a Super Admin approves it. Without a counsel reference it is published unapproved and checkout stays closed (§8.4).', fields: [
        { name: 'kind', label: 'Document', kind: 'select', defaultValue: 'course_terms', options: [
          { value: 'course_terms', label: 'Course terms' }, { value: 'refund_policy', label: 'Refund policy' }] },
        { name: 'body', label: 'Full text', kind: 'textarea', minLength: 20 },
        { name: 'counsel', label: 'Counsel approval reference', optional: true, maxLength: 200, hint: 'Leave empty if counsel has not approved it yet.' },
        reasonField()] });
    if (v) void act(() => post('/admin/academy/terms-versions', { course_id: null, kind: v.kind, body: v.body, counsel_ref: v.counsel || null, reason: v.reason }), proposed);
  }

  async function courseFor(e: Enrollment): Promise<CourseDetail | null> {
    if (!e.course_id) { setMsg({ error: 'This enrollment does not say which course it belongs to. Reload the page.' }); return null; }
    try { return await api<CourseDetail>(`/admin/academy/courses/${e.course_id}`); } catch (err) { setMsg({ error: errorMessage(err) }); return null; }
  }
  async function extraAttempt(e: Enrollment) {
    const c = await courseFor(e); if (!c) return;
    if (c.quizzes.length === 0) { setMsg({ error: 'This course has no assessment.' }); return; }
    const v = await askForm({ title: 'Grant an extra attempt', description: `${e.student ?? 'Student'} · ${e.course}`, confirmLabel: 'Grant attempt', fields: [
      { name: 'quiz', label: 'Assessment', kind: 'select', defaultValue: c.quizzes[0].id,
        options: c.quizzes.map((q) => ({ value: q.id, label: `${q.title}${q.is_final && !/final/i.test(q.title) ? ' (final)' : ''}` })) }, reasonField()] });
    if (v) void act(() => post(`/admin/academy/enrollments/${e.id}/extra-attempt`, { quiz_id: v.quiz, reason: v.reason }), 'Extra attempt granted.');
  }
  async function resetProgress(e: Enrollment) {
    const c = await courseFor(e); if (!c) return;
    const lessons = c.modules.flatMap((m) => m.lessons.map((l) => ({ value: l.id, label: `${m.title} · ${l.title}` })));
    if (lessons.length === 0) { setMsg({ error: 'This course has no lessons.' }); return; }
    const v = await askForm({ title: 'Reset lesson progress', description: `${e.student ?? 'Student'} · ${e.course}. The lesson must be completed again.`,
      confirmLabel: 'Reset progress', tone: 'danger', fields: [
        { name: 'lesson', label: 'Lesson', kind: 'select', defaultValue: lessons[0].value, options: lessons }, reasonField()] });
    if (v) void act(() => post(`/admin/academy/enrollments/${e.id}/reset-progress`, { lesson_id: v.lesson, reason: v.reason }), 'Lesson progress reset.');
  }
  async function resolveMismatch(o: Order) {
    if (o.transactions.length === 0) { setMsg({ error: 'This order has no gateway transaction to resolve against.' }); return; }
    const v = await askForm({ title: 'Propose resolving this payment mismatch', description: `${formatRupees(o.amount_paise)} order · ${formatDateTime(o.created_at)}`,
      confirmLabel: 'Propose resolution', fields: [
        { name: 'tx', label: 'Gateway transaction', kind: 'select', defaultValue: o.transactions[0].id,
          options: o.transactions.map((t) => ({ value: t.id, label: `${sentenceCase(t.status)} ${formatRupees(t.amount_paise)}${t.is_duplicate ? ' (duplicate)' : ''}` })) },
        { name: 'evidence', label: 'Evidence', kind: 'textarea', minLength: 10, maxLength: 2000, hint: 'What the gateway dashboard and bank statement show. At least 10 characters.' },
        reasonField()] });
    if (v) void act(() => post(`/admin/academy/payments/${o.id}/resolve-mismatch`, { transaction_id: v.tx, evidence: v.evidence, reason: v.reason }), proposed);
  }

  return (
    <div className="space-y-6">
      {formDialog}
      <Segmented label="Academy view" options={VIEWS} value={view} onChange={setView} />
      <Alerts error={msg.error ?? courses.error ?? enrollments.error ?? certificates.error ?? orders.error ?? refunds.error} notice={msg.notice} />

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
        <section className="card card-flush"><div className="ds-table-wrap"><table className="table">
          <thead><tr><th>Course</th><th>Price</th><th>Content</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{(courses.data ?? []).map((c) => (
            <tr key={c.id}>
              <td className="font-semibold">{c.title}<div className="text-xs muted">{c.slug}</div></td>
              <td>{formatRupees(c.price_paise)}<div className="text-xs muted">v{c.price_version}</div></td>
              <td className="text-sm">{c.modules} module{c.modules === 1 ? '' : 's'} · {c.lessons} lesson{c.lessons === 1 ? '' : 's'}
                <div className="text-xs muted">{c.quizzes.map((q) => `${q.title}: ${q.bank} question${q.bank === 1 ? '' : 's'}`).join('; ')}</div></td>
              <td><Badge tone={c.status === 'published' ? 'success' : 'neutral'}>{sentenceCase(c.status)}</Badge></td>
              <td className="space-x-1 whitespace-nowrap">
                <button className="btn btn-sm" aria-label={`Edit ${c.title}`} onClick={() => { setEditId(c.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Edit</button>
                <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const t = await ask1(`Add a module to ${c.title}`, { name: 'title', label: 'Module title', maxLength: 200 }, 'Add module');
                  if (t) void act(() => post(`/admin/academy/courses/${c.id}/modules`, { title: t }), 'Module added.');
                }}>+ Module</button>
                {!c.quizzes.some((q) => q.is_final) && <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const n = await ask1(`Add a final assessment to ${c.title}`, { name: 'n', label: 'Questions per attempt', defaultValue: '10', inputMode: 'numeric',
                    pattern: /^[1-9]\d{0,2}$/, patternMessage: 'Enter a whole number from 1 to 999.', hint: '30-minute time limit.' }, 'Add assessment');
                  if (n) void act(() => post(`/admin/academy/courses/${c.id}/quizzes`, { title: 'Final assessment', is_final: true, questions_per_attempt: Number(n), time_limit_min: 30 }), 'Final assessment added.');
                }}>+ Final</button>}
                {c.status === 'draft' && <button className="btn btn-sm" onClick={() => act(() => post(`/admin/academy/courses/${c.id}/publish`), 'Published.')}>Publish</button>}
                <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const v = await askForm({ title: `Propose a new price for ${c.title}`, description: `Current price ${formatRupees(c.price_paise)} (version ${c.price_version}).`,
                    confirmLabel: 'Propose price', fields: [{ name: 'price', label: 'New price (₹)', ...RUPEES }, reasonField()] });
                  if (v) void act(() => post(`/admin/academy/courses/${c.id}/price`, { price_paise: parseRupees(v.price), reason: v.reason }), proposed);
                }}>Price…</button>
              </td>
            </tr>))}</tbody>
        </table></div></section>
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Terms and refund policy</h2>
          <p className="muted">A new version is a proposal (Finance or Super Admin approves). Without a counsel reference it is published unapproved, and checkout stays closed (§8.4).</p>
          <button className="btn btn-secondary btn-sm" onClick={() => void proposeTerms()}>Propose a new version…</button>
        </section>
      </>) : <p className="card muted">Course editing is for the Academy Admin.</p>)}

      {view === 'Enrollments' && (canEnrol ? (
        <section className="card card-flush"><div className="ds-table-wrap"><table className="table">
          <thead><tr><th>Student</th><th>Course</th><th>Status</th><th>Certificate</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{(enrollments.data ?? []).map((e) => (
            <tr key={e.id}>
              <td>{e.student ?? '—'}</td><td>{e.course}</td>
              <td><StatusBadge domain="enrollment" status={e.status} />{e.suspension_reason && <div className="text-xs muted">{e.suspension_reason}</div>}</td>
              <td>{e.certificate ? <span className="inline-flex items-center gap-1">{e.certificate.verificationCode} <StatusBadge domain="certificate" status={e.certificate.status} /></span> : '—'}</td>
              <td className="space-x-1 whitespace-nowrap">
                {['active', 'completed'].includes(e.status) && <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const r = await ask1('Suspend this enrollment?', reasonField('Suspension reason'), 'Suspend', 'danger');
                  if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/suspend`, { reason: r }), 'Suspended.');
                }}>Suspend</button>}
                {e.status === 'suspended' && <button className="btn btn-sm" onClick={async () => {
                  const r = await ask1('Reinstate this enrollment?', reasonField('Reinstatement reason'), 'Reinstate');
                  if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/reinstate`, { reason: r }), 'Reinstated.');
                }}>Reinstate</button>}
                {e.status === 'active' && <button className="btn btn-secondary btn-sm" onClick={() => void extraAttempt(e)}>Extra attempt…</button>}
                {['active', 'completed'].includes(e.status) && <button className="btn btn-secondary btn-sm" onClick={() => void resetProgress(e)}>Reset lesson…</button>}
                {['active', 'completed', 'suspended'].includes(e.status) && <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const r = await ask1('Propose revoking this enrollment?', reasonField('Revocation reason (fraud or breach)'), 'Propose revocation', 'danger');
                  if (r) void act(() => post(`/admin/academy/enrollments/${e.id}/revoke`, { reason: r }), proposed);
                }}>Revoke…</button>}
              </td>
            </tr>))}</tbody>
        </table></div></section>) : <p className="card muted">Enrollments are for the Academy Admin and Compliance.</p>)}

      {view === 'Certificates' && (canEnrol ? (
        <section className="card card-flush">
          <form className="flex flex-wrap items-end gap-2 p-5 pb-3" onSubmit={(ev) => { ev.preventDefault(); setCode(String(new FormData(ev.currentTarget).get('code') ?? '').trim()); }}>
            <label className="text-sm">Verification code<input className="input mt-1" name="code" defaultValue={code} maxLength={32} autoComplete="off" /></label>
            <button className="btn btn-secondary btn-sm">Search</button>
            {code && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCode('')}>Show all</button>}
          </form>
          <div className="ds-table-wrap"><table className="table">
            <thead><tr><th>Code</th><th>Holder</th><th>Course</th><th>Issued</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {certificates.data && certificates.data.length === 0 && <tr><td colSpan={6} className="muted">{code ? 'No certificate has this code.' : 'No certificates issued yet.'}</td></tr>}
              {(certificates.data ?? []).map((c) => (
                <tr key={c.id}>
                  <td className="font-semibold">{c.code}</td><td>{c.holder}</td><td>{c.course}</td><td>{formatDate(c.issued_at)}</td>
                  <td><StatusBadge domain="certificate" status={c.status} /></td>
                  <td className="space-x-1 whitespace-nowrap">
                    {c.status === 'valid' && <button className="btn btn-secondary btn-sm" onClick={async () => {
                      const r = await ask1(`Suspend certificate ${c.code}?`, reasonField('Suspension reason'), 'Suspend', 'danger');
                      if (r) void act(() => post(`/admin/academy/certificates/${c.id}/suspend`, { reason: r }), 'Certificate suspended.');
                    }}>Suspend</button>}
                    {c.status === 'suspended' && <button className="btn btn-sm" onClick={async () => {
                      const r = await ask1(`Reinstate certificate ${c.code}?`, reasonField('Reinstatement reason'), 'Reinstate');
                      if (r) void act(() => post(`/admin/academy/certificates/${c.id}/reinstate`, { reason: r }), 'Certificate reinstated.');
                    }}>Reinstate</button>}
                    {c.status !== 'revoked' && <button className="btn btn-secondary btn-sm" onClick={async () => {
                      const r = await ask1(`Propose revoking certificate ${c.code}?`, reasonField('Revocation reason'), 'Propose revocation', 'danger');
                      if (r) void act(() => post(`/admin/academy/certificates/${c.enrollment_id}/revoke`, { reason: r }), proposed);
                    }}>Revoke…</button>}
                  </td>
                </tr>))}
            </tbody>
          </table></div>
        </section>) : <p className="card muted">Certificates are for the Academy Admin and Compliance.</p>)}

      {view === 'Payments' && canMoney && <SettlementImport onDone={(n) => setMsg({ notice: n })} onError={(err) => setMsg({ error: err })} />}
      {view === 'Payments' && (canMoney ? (
        <section className="card card-flush"><div className="ds-table-wrap"><table className="table">
          <thead><tr><th>Created</th><th>Amount</th><th>Gateway</th><th>Status</th><th>Payments</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{(orders.data ?? []).map((o) => (
            <tr key={o.id}>
              <td>{formatDateTime(o.created_at)}</td><td>{formatRupees(o.amount_paise)}</td><td>{sentenceCase(o.gateway)}</td>
              <td><Badge tone={ORDER_TONE[o.status] ?? 'neutral'}>{sentenceCase(o.status)}</Badge></td>
              <td className="text-xs">{o.transactions.map((t) => `${sentenceCase(t.status)} ${formatRupees(t.amount_paise)}${t.is_duplicate ? ' (duplicate)' : ''}`).join('; ') || '—'}</td>
              <td className="space-x-1 whitespace-nowrap">
                <button className="btn btn-secondary btn-sm" onClick={() => act(() => post(`/admin/academy/payments/${o.id}/reconcile`), 'Re-fetched from the gateway.')}>Re-fetch</button>
                {o.status === 'mismatch_review' && <button className="btn btn-sm" onClick={() => void resolveMismatch(o)}>Resolve mismatch…</button>}
                {o.transactions.filter((t) => ['captured', 'partially_refunded'].includes(t.status)).map((t) => (
                  <button key={t.id} className="btn btn-secondary btn-sm" onClick={async () => {
                    const left = BigInt(t.amount_paise) - BigInt(t.refunded_amount_paise);
                    const v = await askForm({ title: 'Propose a refund', description: `Payment ${formatRupees(t.amount_paise)} · refundable ${formatRupees(left)}`,
                      confirmLabel: 'Propose refund', fields: [
                        { name: 'kind', label: 'Refund', kind: 'select', defaultValue: 'full', options: [{ value: 'full', label: 'Full' }, { value: 'partial', label: 'Partial' }] },
                        { name: 'amount', label: 'Amount (₹)', ...RUPEES, defaultValue: `${left / 100n}.${(left % 100n).toString().padStart(2, '0')}`,
                          check: (a) => (BigInt(parseRupees(a)) > left ? `At most ${formatRupees(left)}.` : null) }, reasonField()] });
                    if (v) void act(() => post('/admin/academy/refunds', { transaction_id: t.id, kind: v.kind, amount_paise: parseRupees(v.amount), reason_code: 'policy', reason: v.reason }), proposed);
                  }}>Refund…</button>))}
              </td>
            </tr>))}</tbody>
        </table></div></section>) : <p className="card muted">Payments are for Finance.</p>)}

      {view === 'Refunds' && (canMoney ? (
        <section className="card card-flush"><div className="ds-table-wrap"><table className="table">
          <thead><tr><th>Requested</th><th>Kind</th><th>Amount</th><th>Reason</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{(refunds.data ?? []).map((r) => (
            <tr key={r.id}>
              <td>{formatDateTime(r.created_at)}</td><td>{sentenceCase(r.kind)}</td><td>{formatRupees(r.amount_paise)}</td><td>{sentenceCase(r.reason_code)}</td>
              <td><Badge tone={REFUND_TONE[r.status] ?? 'neutral'}>{sentenceCase(r.status)}</Badge></td>
              <td className="space-x-1 whitespace-nowrap">
                {r.status === 'failed' && <button className="btn btn-sm" onClick={() => act(() => post(`/admin/academy/refunds/${r.id}/retry`), 'Sent to the gateway again.')}>Retry</button>}
                {['approved', 'failed'].includes(r.status) && <button className="btn btn-secondary btn-sm" onClick={async () => {
                  const x = await ask1('Propose cancelling this refund?', reasonField('Cancellation reason'), 'Propose cancellation', 'danger');
                  if (x) void act(() => post(`/admin/academy/refunds/${r.id}/cancel`, { reason: x }), proposed);
                }}>Cancel…</button>}
              </td>
            </tr>))}</tbody>
        </table></div></section>) : <p className="card muted">Refunds are for Finance.</p>)}
    </div>
  );
}
