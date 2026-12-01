'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, humanize } from '@/lib/format';
import { DISPUTE_STATUS, label } from '@/lib/labels';
import { DOCUMENT_ACCEPT, filesIn, uploadFiles } from '@/lib/upload';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { EmptyState } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';

// Disputes (v3.2 §11.18, §13.10). Parties see the disputes on their deals, collections, settlements and commission: the evidence
// thread, information requests addressed to them, the resolution and its appeal deadline. COSMY Group staff decide with
// maker-checker; nothing is decided automatically, and late evidence is never a reason on its own (P-05).

interface Evidence { id: string; kind: string; org_id: string | null; file_id: string | null; comment: string | null; at: string }
interface Dispute { id: string; subject_type: string; subject_id: string; category: string; status: string; outcome: string | null;
  outcome_rationale: string | null; description: string; raised_by_org_id: string | null; raised_by: string; sla_due_at: string;
  party_response_due_at: string | null; requested_from_org_id: string | null; resolved_at: string | null; appeal_deadline: string | null;
  evidence: Evidence[]; appeals: { appellant_org_id: string; decision: string | null }[]; created_at: string }

const OUTCOME: Record<string, string> = { upheld: 'Upheld', rejected: 'Rejected', adjusted: 'Adjusted', voided: 'Voided',
  insufficient_evidence: 'Insufficient evidence', mutual_agreement: 'Closed by agreement' };
const KIND: Record<string, string> = { evidence: 'Evidence', response: 'Response', info_request: 'COSMY Group asked', notice: 'Treatment notice',
  notice_response: 'Response to notice', appeal: 'Appeal' };

function Disputes() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [busy, setBusy] = useState(false);
  const listL = useCallback(() => api<Dispute[]>('/disputes', { orgId }), [orgId]);
  const list = useLoad(orgId ? listL : null);
  const oneL = useCallback(() => api<Dispute>(`/disputes/${openId}`, { orgId }), [orgId, openId]);
  const one = useLoad(orgId && openId ? oneL : null);
  const d = one.data;

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setMsg({});
    try { await fn(); setMsg({ notice: done }); await Promise.all([list.reload(), one.reload()]); } catch (e) { setMsg({ error: errorMessage(e) }); }
    finally { setBusy(false); }
  }

  function addEvidence(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const comment = String(new FormData(form).get('comment') ?? '').trim();
    void act(async () => {
      const ids = await uploadFiles(orgId!, 'evidence', filesIn(form, 'files'));
      await api(`/disputes/${d!.id}/evidence`, { method: 'POST', orgId, ...json({ ...(comment ? { comment } : {}), evidence_file_ids: ids }) });
      form.reset();
    }, 'Added to the dispute.');
  }

  function appeal(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const grounds = String(new FormData(form).get('grounds') ?? '').trim();
    void act(async () => {
      const ids = await uploadFiles(orgId!, 'evidence', filesIn(form, 'files'));
      await api(`/disputes/${d!.id}/appeal`, { method: 'POST', orgId, idempotencyKey: true, ...json({ grounds, evidence_file_ids: ids }) });
    }, 'Appeal filed. An uninvolved COSMY Group reviewer will decide it.');
  }

  const subjectHref = (x: Dispute) => x.subject_type === 'deal' ? orgHref(`/deals/${x.subject_id}`, orgId) : x.subject_type === 'collection' ? orgHref('/collections', orgId) : null;
  const askedMe = d && d.status === 'awaiting_party' && d.requested_from_org_id === orgId;
  const canAppeal = d && ['resolved', 'appealed'].includes(d.status) && d.appeal_deadline && new Date(d.appeal_deadline) > new Date()
    && d.outcome && d.outcome !== 'mutual_agreement' && !d.appeals.some((a) => a.appellant_org_id === orgId) && org?.role === 'org_owner';

  return (
    <div>
      <div className="mb-6"><h1 className="text-[26px] font-bold">Disputes</h1><p className="mt-1 text-[15px] muted">Quantity, quality, delivery, collection, settlement and commission disputes</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to see disputes.">
        <div className="space-y-6">
          <Alerts error={msg.error ?? list.error ?? one.error} notice={msg.notice} />
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">Your disputes</h2>
            {list.data && list.data.length === 0 ? <EmptyState icon="shield" title="No disputes">Raise a dispute from the DealPass, the collection or the settlement it concerns.</EmptyState> : (
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Opened</th><th>About</th><th>Category</th><th>Raised by</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {list.loading && !list.data && <tr><td colSpan={6} className="muted">Loading…</td></tr>}
                  {(list.data ?? []).map((x) => (
                    <tr key={x.id}>
                      <td>{formatDateTime(x.created_at)}</td><td className="capitalize">{x.subject_type}</td><td className="capitalize">{humanize(x.category)}</td>
                      <td>{x.raised_by === 'system' ? 'System (automatic)' : x.raised_by_org_id === orgId ? 'You' : 'The other party'}</td>
                      <td><span className="badge">{label(DISPUTE_STATUS, x.status)}</span>{x.status === 'awaiting_party' && x.requested_from_org_id === orgId && <span className="badge badge-amber ml-1">your response needed</span>}</td>
                      <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(x.id)}>Open</button></td>
                    </tr>))}
                </tbody>
              </table></div>)}
          </section>

          {d && (
            <section className="card space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold capitalize">{humanize(d.category)} dispute</h2>
                  <p className="text-sm muted">{label(DISPUTE_STATUS, d.status)} · resolution target {formatDateTime(d.sla_due_at)}
                    {subjectHref(d) && <> · <Link className="underline" href={subjectHref(d)!}>open the {d.subject_type}</Link></>}</p>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(null)}>Close</button>
              </div>
              <p className="text-sm">{d.description}</p>
              {d.outcome && (
                <div className="rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <p><strong>Outcome: {OUTCOME[d.outcome] ?? d.outcome}</strong>{d.resolved_at && <> · {formatDateTime(d.resolved_at)}</>}</p>
                  {d.outcome_rationale && <p className="mt-1">{d.outcome_rationale}</p>}
                  {d.appeal_deadline && d.status !== 'closed' && <p className="mt-1 muted">Appeals close {formatDateTime(d.appeal_deadline)} (one per party).</p>}
                </div>)}
              <h3 className="font-semibold">Thread</h3>
              <ul className="space-y-2 text-sm">
                {d.evidence.length === 0 && <li className="muted">No entries yet.</li>}
                {d.evidence.map((e) => (
                  <li key={e.id} className="rounded-xl border px-4 py-2" style={{ borderColor: 'var(--border)' }}>
                    <span className="badge">{KIND[e.kind] ?? humanize(e.kind)}</span> <span className="muted">{e.org_id === orgId ? 'you' : e.org_id ? 'other party' : 'COSMY Group'} · {formatDateTime(e.at)}</span>
                    {e.comment && <p className="mt-1">{e.comment}</p>}{e.file_id && <p className="mt-1 text-xs muted">File attached</p>}
                  </li>))}
              </ul>
              {['open', 'under_review', 'awaiting_party', 'determination_pending'].includes(d.status) && (
                <form className="space-y-2" onSubmit={addEvidence}>
                  <h3 className="font-semibold">{askedMe ? 'Respond to COSMY Group' : 'Add evidence or a comment'}</h3>
                  <textarea className="input min-h-[80px] w-full" name="comment" maxLength={4000} aria-label="Comment" placeholder="What happened, with dates and figures" />
                  <input className="input" type="file" name="files" multiple accept={DOCUMENT_ACCEPT} aria-label="Evidence files" />
                  <div className="flex flex-wrap gap-2">
                    <button className="btn" disabled={busy}>{askedMe ? 'Send response' : 'Add'}</button>
                    {d.raised_by_org_id === orgId && ['open', 'under_review', 'awaiting_party'].includes(d.status) && org?.role === 'org_owner' && (
                      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => {
                        const reason = window.prompt('Why are you withdrawing this dispute? (at least 5 characters)')?.trim();
                        if (reason && reason.length >= 5) void act(() => api(`/disputes/${d.id}/withdraw`, { method: 'POST', orgId, ...json({ reason }) }), 'Dispute withdrawn.');
                      }}>Withdraw</button>)}
                  </div>
                </form>)}
              {canAppeal && (
                <form className="space-y-2" onSubmit={appeal}>
                  <h3 className="font-semibold">Appeal this resolution</h3>
                  <textarea className="input min-h-[80px] w-full" name="grounds" required minLength={10} maxLength={4000} aria-label="Grounds of appeal" placeholder="Why the resolution is wrong" />
                  <input className="input" type="file" name="files" multiple accept={DOCUMENT_ACCEPT} aria-label="Appeal evidence" />
                  <button className="btn" disabled={busy}>File appeal</button>
                </form>)}
            </section>)}
        </div>
      </OrgGate>
    </div>
  );
}

export default function DisputesPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Disputes /></Suspense>;
}
