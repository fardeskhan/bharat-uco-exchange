'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, humanize, sentenceCase } from '@/lib/format';
import { Badge, StatusBadge, useConfirm } from './ds';
import { useLoad } from '@/lib/use-load';
import { Segmented } from './kit';
import { Alerts } from './ui';

// COSMY Group dispute console (v3.2 §11.18, §13.12, §18 "Disputes"): queue by SLA, evidence thread with staff-only notes, claim,
// information requests, aggregator treatment notices (§10.5, P-06), and resolution proposals. A proposal executes only when a
// different eligible checker approves it in Approvals; an appeal decision is proposed by an uninvolved Super Admin (DEC-M6-1).

interface Row { id: string; subject_type: string; subject_id: string; category: string; status: string; outcome: string | null; sla_due_at: string;
  sla_breached_at: string | null; evidence_overdue: boolean; raised_by: string; created_at: string; appeal_deadline: string | null }
interface Detail extends Row { description: string; parties: string[]; requested_from_org_id: string | null; outcome_rationale: string | null;
  evidence: { id: string; kind: string; org_id: string | null; file_id: string | null; comment: string | null; internal: boolean; at: string }[];
  notices: { id: string; proposed_treatment: string; notice: string; response_due_at: string }[];
  appeals: { id: string; appellant_org_id: string; grounds: string; decision: string | null }[] }

const QUEUES = ['Open', 'In review', 'Decided', 'All'] as const;
type Queue = (typeof QUEUES)[number];
const STATUS_FOR: Record<Queue, string[]> = { Open: ['open'], 'In review': ['under_review', 'awaiting_party', 'determination_pending', 'appealed'],
  Decided: ['resolved', 'closed', 'withdrawn'], All: [] };
const post = (p: string, body: unknown = {}) => api<Record<string, unknown>>(p, { method: 'POST', body: JSON.stringify(body) });

export function DisputesConsole({ roles }: { roles: string[] }) {
  const [queue, setQueue] = useState<Queue>('Open');
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [busy, setBusy] = useState(false);
  const rows = useLoad(useCallback(() => api<Row[]>('/admin/disputes'), []));
  const oneL = useCallback(() => api<Detail>(`/admin/disputes/${openId}`), [openId]);
  const one = useLoad(openId ? oneL : null);
  const d = one.data;
  const list = (rows.data ?? []).filter((r) => STATUS_FOR[queue].length === 0 || STATUS_FOR[queue].includes(r.status));

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setMsg({});
    try { await fn(); setMsg({ notice: done }); await Promise.all([rows.reload(), one.reload()]); } catch (e) { setMsg({ error: errorMessage(e) }); }
    finally { setBusy(false); }
  }
  const { askForm, dialog: formDialog } = useConfirm();

  async function requestInfo(x: Detail) {
    const v = await askForm({ title: 'Request information', description: 'The party is notified and the dispute waits for their response.',
      confirmLabel: 'Send request', fields: [
        { name: 'org', label: 'Ask which party?', kind: 'select', defaultValue: x.parties[0],
          options: x.parties.map((p, i) => ({ value: p, label: `Party ${i + 1} (${p.slice(0, 8)})` })) },
        { name: 'message', label: 'What do you need from them?', kind: 'textarea', minLength: 5, maxLength: 4000 }] });
    if (v) void act(() => post(`/admin/disputes/${x.id}/request-info`, { org_id: v.org, message: v.message }), 'Information requested.');
  }
  async function aggregatorNotice(x: Detail) {
    const v = await askForm({ title: 'Send a treatment notice to the aggregator', confirmLabel: 'Send notice', fields: [
      { name: 'treatment', label: 'Proposed treatment', kind: 'select', defaultValue: 'collection_loss', options: [
        { value: 'same_lot', label: 'Same lot' }, { value: 'cross_lot', label: 'Cross lot' }, { value: 'collection_loss', label: 'Collection loss' }] },
      { name: 'notice', label: 'Notice to the aggregator', kind: 'textarea', minLength: 5, maxLength: 4000 }] });
    if (v) void act(() => post(`/admin/disputes/${x.id}/aggregator-notice`, { proposed_treatment: v.treatment, notice: v.notice }), 'Treatment notice sent.');
  }
  async function internalNote(x: Detail) {
    const v = await askForm({ title: 'Add an internal note', description: 'Visible to COSMY Group staff only.', confirmLabel: 'Add note',
      fields: [{ name: 'note', label: 'Note', kind: 'textarea', maxLength: 4000 }] });
    if (v) void act(() => post(`/admin/disputes/${x.id}/notes`, { note: v.note }), 'Note added.');
  }

  function propose(e: FormEvent<HTMLFormElement>, appeal: boolean) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) ?? '').trim();
    const effects: Record<string, unknown> = {};
    if (v('final_qty_kg')) effects.determination = { final_qty_kg: v('final_qty_kg') };
    if (v('quality_outcome')) effects.quality_outcome = v('quality_outcome');
    if (v('corrected_qty_kg')) effects.corrected_qty_kg = v('corrected_qty_kg');
    if (v('settlement_resolution')) effects.settlement_resolution = v('settlement_resolution');
    if (v('cross_lot_id')) effects.cross_lot = { lot_id: v('cross_lot_id'), reason: v('cross_lot_reason'), inspection_evidence_ref: v('cross_lot_evidence') || null };
    const refs = f.getAll('evidence_refs').map(String);
    const body = { outcome: v('outcome') || undefined, rationale: v('rationale'), evidence_refs: refs, effects, reason: v('reason'),
      ...(appeal ? { decision: v('decision') } : {}) };
    void act(() => post(`/admin/disputes/${d!.id}/${appeal ? 'appeal-decision' : 'propose'}`, body),
      'Proposed — it executes when an eligible checker approves it in Approvals.');
  }

  const refsFor = (x: Detail) => x.evidence.filter((e) => !e.internal && e.org_id);
  const effectFields = (x: Detail) => (
    <div className="grid gap-2 sm:grid-cols-2">
      {x.subject_type === 'deal' && !x.category.startsWith('commission') && <>
        <input className="input" name="final_qty_kg" inputMode="decimal" placeholder="Final quantity, kg (if determined)" aria-label="Final quantity" />
        {x.category === 'quality' && <select className="input" name="quality_outcome" aria-label="Quality outcome" defaultValue="">
          <option value="">Quality outcome…</option><option value="accepted">Accepted</option><option value="adjusted">Adjusted</option><option value="rejected">Rejected</option></select>}
      </>}
      {x.subject_type === 'collection' && <>
        <input className="input" name="corrected_qty_kg" inputMode="decimal" placeholder="Corrected quantity, kg" aria-label="Corrected quantity" />
        <input className="input" name="cross_lot_id" placeholder="Cross-lot: lot id L2 (only if the receiving lot is short)" aria-label="Cross-lot lot id" />
        <input className="input" name="cross_lot_reason" placeholder="Why this lot was chosen" aria-label="Cross-lot reason" />
        <input className="input" name="cross_lot_evidence" placeholder="Stock-count evidence id (other storage location)" aria-label="Cross-lot inspection evidence" />
      </>}
      {x.subject_type === 'settlement' && <select className="input" name="settlement_resolution" aria-label="Settlement" required>
        <option value="confirm">Confirm the reported settlement</option><option value="void">Void the reported settlement</option></select>}
    </div>);

  return (
    <div className="space-y-6">
      {formDialog}
      <Segmented label="Dispute queue" options={QUEUES} value={queue} onChange={setQueue} />
      <Alerts error={msg.error ?? rows.error ?? one.error} notice={msg.notice} />
      <section className="card card-flush">
        <h2 className="panel-title p-5 pb-3">Disputes</h2>
        <div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Opened</th><th>Subject</th><th>Category</th><th>SLA</th><th>Status</th><th /></tr></thead>
          <tbody>
            {list.length === 0 && <tr><td colSpan={6} className="muted">Nothing in this queue.</td></tr>}
            {list.map((r) => (
              <tr key={r.id}>
                <td>{formatDateTime(r.created_at)}<div className="text-xs muted">{r.raised_by === 'system' ? 'system' : 'party'}</div></td>
                <td>{sentenceCase(r.subject_type)}</td><td>{sentenceCase(r.category)}</td>
                <td>{formatDateTime(r.sla_due_at)}{r.sla_breached_at && <Badge tone="danger" className="ml-1">SLA breached</Badge>}
                  {r.evidence_overdue && <Badge tone="warning" className="ml-1">Evidence overdue</Badge>}</td>
                <td><StatusBadge domain="dispute" status={r.status} />{r.outcome && <div className="text-xs muted">{sentenceCase(r.outcome)}</div>}</td>
                <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(r.id)}>Open</button></td>
              </tr>))}
          </tbody>
        </table></div>
      </section>

      {d && (
        <section className="card space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-xl font-bold">{sentenceCase(d.category)} · {d.subject_type}</h2>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm muted"><StatusBadge domain="dispute" status={d.status} /> subject {d.subject_id.slice(0, 8)} · {d.parties.length} part{d.parties.length === 1 ? 'y' : 'ies'}</p></div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(null)}>Close</button>
          </div>
          <p className="text-sm">{d.description}</p>
          <div className="flex flex-wrap gap-2">
            {d.status === 'open' && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/disputes/${d.id}/claim`), 'Claimed.')}>Claim</button>}
            {d.status === 'under_review' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void requestInfo(d)}>Request information…</button>}
            {d.status === 'under_review' && d.subject_type === 'collection' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void aggregatorNotice(d)}>Aggregator notice…</button>}
            {!['closed', 'withdrawn'].includes(d.status) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void internalNote(d)}>Internal note…</button>}
          </div>
          <h3 className="font-semibold">Thread</h3>
          <ul className="space-y-2 text-sm">{d.evidence.map((e) => (
            <li key={e.id} className="rounded-xl border px-4 py-2" style={{ borderColor: 'var(--border)' }}>
              <Badge tone={e.internal ? 'warning' : 'neutral'}>{e.internal ? 'Internal' : sentenceCase(e.kind)}</Badge>{' '}
              <span className="muted">{e.org_id ? e.org_id.slice(0, 8) : 'COSMY Group'} · {formatDateTime(e.at)}</span>
              {e.comment && <p className="mt-1">{e.comment}</p>}{e.file_id && <p className="mt-1 text-xs muted">file {e.file_id.slice(0, 8)}</p>}
            </li>))}</ul>

          {d.status === 'under_review' && (
            <form className="space-y-2 border-t pt-4" style={{ borderColor: 'var(--border)' }} onSubmit={(e) => propose(e, false)}>
              <h3 className="font-semibold">Propose a resolution</h3>
              <select className="input" name="outcome" aria-label="Outcome">{['upheld', 'adjusted', 'rejected', 'voided', 'insufficient_evidence'].map((o) => <option key={o} value={o}>{humanize(o)}</option>)}</select>
              {effectFields(d)}
              <fieldset className="text-sm"><legend className="font-medium">Evidence relied on (at least one, except insufficient evidence)</legend>
                {refsFor(d).map((e) => <label key={e.id} className="mr-4 inline-flex items-center gap-1"><input type="checkbox" name="evidence_refs" value={e.id} />{humanize(e.kind)} · {formatDateTime(e.at)}</label>)}</fieldset>
              <textarea className="input min-h-[80px] w-full" name="rationale" required minLength={10} aria-label="Rationale" placeholder="Rationale shown to the parties" />
              <input className="input" name="reason" required minLength={5} aria-label="Reason for the approver" placeholder="Reason for the approver" />
              <button className="btn" disabled={busy}>Propose</button>
            </form>)}
          {d.status === 'appealed' && roles.includes('super_admin') && (
            <form className="space-y-2 border-t pt-4" style={{ borderColor: 'var(--border)' }} onSubmit={(e) => propose(e, true)}>
              <h3 className="font-semibold">Appeal decision</h3>
              <p className="text-xs muted">Only a Super Admin who was neither maker nor checker of the resolution may propose; an uninvolved Independent Reviewer or Super Admin confirms.</p>
              {d.appeals.map((a) => <p key={a.id} className="text-sm"><strong>{a.appellant_org_id.slice(0, 8)}:</strong> {a.grounds}</p>)}
              <select className="input" name="decision" aria-label="Decision"><option value="upheld_original">Uphold the original</option><option value="changed">Change the outcome</option></select>
              <select className="input" name="outcome" aria-label="New outcome" defaultValue=""><option value="">(new outcome, if changed)</option>
                {['upheld', 'adjusted', 'rejected', 'insufficient_evidence'].map((o) => <option key={o} value={o}>{humanize(o)}</option>)}</select>
              {effectFields(d)}
              <fieldset className="text-sm">{refsFor(d).map((e) => <label key={e.id} className="mr-4 inline-flex items-center gap-1"><input type="checkbox" name="evidence_refs" value={e.id} />{humanize(e.kind)}</label>)}</fieldset>
              <textarea className="input min-h-[80px] w-full" name="rationale" required minLength={10} aria-label="Rationale" placeholder="Rationale" />
              <input className="input" name="reason" required minLength={5} aria-label="Reason" placeholder="Reason for the approver" />
              <button className="btn" disabled={busy}>Propose appeal decision</button>
            </form>)}
        </section>)}
    </div>
  );
}
