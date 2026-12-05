'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, humanize, sentenceCase } from '@/lib/format';
import { DOCUMENT_ACCEPT, filesIn, uploadFiles } from '@/lib/upload';
import { useLoad } from '@/lib/use-load';
import { rules, validate } from '@/lib/validation';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate } from '@/components/ui';
import { Badge, DataTable, Field, StatusBadge, useConfirm, type Column } from '@/components/ds';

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
// Appeal grounds: the API accepts 10 to 4000 characters.
const GROUNDS_RULES = [rules.required('Grounds of appeal'), rules.minLength(10, 'Grounds of appeal'), rules.maxLength(4000, 'Grounds of appeal')];

const KIND: Record<string, string> = { evidence: 'Evidence', response: 'Response', info_request: 'COSMY Group asked', notice: 'Treatment notice',
  notice_response: 'Response to notice', appeal: 'Appeal' };

function Disputes() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [busy, setBusy] = useState(false);
  const [grounds, setGrounds] = useState<string | null>(null);
  const { askReason, dialog: confirmDialog } = useConfirm();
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
    const text = String(new FormData(form).get('grounds') ?? '').trim();
    const problem = validate({ grounds: text }, { grounds: GROUNDS_RULES }).grounds ?? null;
    if (problem) { setGrounds(problem); form.querySelector<HTMLElement>('[name="grounds"]')?.focus(); return; }
    setGrounds(null);
    void act(async () => {
      const ids = await uploadFiles(orgId!, 'evidence', filesIn(form, 'files'));
      await api(`/disputes/${d!.id}/appeal`, { method: 'POST', orgId, idempotencyKey: true, ...json({ grounds: text, evidence_file_ids: ids }) });
    }, 'Appeal filed. An uninvolved COSMY Group reviewer will decide it.');
  }

  async function withdraw(id: string) {
    const reason = await askReason({ title: 'Withdraw this dispute?', description: 'COSMY Group stops reviewing it. The reason is recorded in the dispute.',
      label: 'Why are you withdrawing it?', confirmLabel: 'Withdraw dispute', tone: 'danger' });
    if (reason) void act(() => api(`/disputes/${id}/withdraw`, { method: 'POST', orgId, ...json({ reason }) }), 'Dispute withdrawn.');
  }

  const subjectHref = (x: Dispute) => x.subject_type === 'deal' ? orgHref(`/deals/${x.subject_id}`, orgId) : x.subject_type === 'collection' ? orgHref('/collections', orgId) : null;
  const askedMe = d && d.status === 'awaiting_party' && d.requested_from_org_id === orgId;
  const canAppeal = d && ['resolved', 'appealed'].includes(d.status) && d.appeal_deadline && new Date(d.appeal_deadline) > new Date()
    && d.outcome && d.outcome !== 'mutual_agreement' && !d.appeals.some((a) => a.appellant_org_id === orgId) && org?.role === 'org_owner';

  const cols: Column<Dispute>[] = [
    { key: 'opened', header: 'Opened', cell: (x) => formatDateTime(x.created_at) },
    { key: 'about', header: 'About', cell: (x) => sentenceCase(x.subject_type) },
    { key: 'category', header: 'Category', cell: (x) => sentenceCase(x.category) },
    { key: 'raised', header: 'Raised by', cell: (x) => x.raised_by === 'system' ? 'System (automatic)' : x.raised_by_org_id === orgId ? 'You' : 'The other party' },
    { key: 'status', header: 'Status', cell: (x) => <span className="inline-flex flex-wrap gap-1"><StatusBadge domain="dispute" status={x.status} />
      {x.status === 'awaiting_party' && x.requested_from_org_id === orgId && <Badge tone="warning">Your response needed</Badge>}</span> },
    { key: 'open', header: '', srHeader: 'Actions', cell: (x) => <button type="button" className="btn btn-secondary btn-sm" aria-label={`Open the ${humanize(x.category)} dispute`}
      onClick={() => setOpenId(x.id)}>Open</button> },
  ];

  return (
    <div>
      {confirmDialog}
      <div className="mb-6"><h1 className="text-[26px] font-bold">Disputes</h1><p className="mt-1 text-[15px] muted">Quantity, quality, delivery, collection, settlement and commission disputes</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to see disputes.">
        <div className="space-y-6">
          <Alerts error={msg.error ?? list.error ?? one.error} notice={msg.notice} />
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">Your disputes</h2>
            <DataTable caption="Your disputes" columns={cols} rows={list.data} rowKey={(x) => x.id} loading={list.loading} error={null}
              empty={{ icon: 'shield', title: 'No disputes', body: 'Raise a dispute from the DealPass, the collection or the settlement it concerns.' }} />
          </section>

          {d && (
            <section className="card space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold">{sentenceCase(d.category)} dispute</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm muted"><StatusBadge domain="dispute" status={d.status} /> resolution target {formatDateTime(d.sla_due_at)}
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
                    <Badge tone={e.kind === 'info_request' ? 'warning' : 'neutral'}>{KIND[e.kind] ?? sentenceCase(e.kind)}</Badge> <span className="muted">{e.org_id === orgId ? 'you' : e.org_id ? 'other party' : 'COSMY Group'} · {formatDateTime(e.at)}</span>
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
                      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void withdraw(d.id)}>Withdraw dispute</button>)}
                  </div>
                </form>)}
              {canAppeal && (
                <form className="space-y-2" onSubmit={appeal} noValidate>
                  <h3 className="font-semibold">Appeal this resolution</h3>
                  <Field label="Grounds of appeal" required error={grounds} hint="At least 10 characters: why the resolution is wrong.">
                    {(p) => <textarea className="input min-h-[80px] w-full" name="grounds" maxLength={4000} {...p} />}
                  </Field>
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
