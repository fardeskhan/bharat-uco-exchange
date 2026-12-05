'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { ClientError } from '@/lib/errors';
import { dealSteps } from '@/lib/dashboard';
import { dealTerms, formatDate, formatDateTime, formatRupees, humanize, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN, sentenceCase } from '@/lib/format';
import { Icon } from '@/components/icons';
import { Timeline } from '@/components/kit';
import { COMMISSION_STATUS, label } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { filesIn, requireFiles, uploadFiles } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, SectionError } from '@/components/ui';
import { StatusBadge, useConfirm } from '@/components/ds';

// §13.8 DealPass page. Three separate badges with fixed labels (§9.2 rule 6): "Deal", "Settlement (offline, between parties)",
// "COSMY commission, your side". There is no combined "fully paid" indicator. Contacts appear only after both owners accept the
// same version and hash (B20), through their own audited endpoint. Each action shows only when the caller's membership holds
// the permission the API requires for it (SPEC-50); the API still decides.

interface Deal { id: string; deal_code: string; status: string; quality_status: string; settlement_status: string; my_side: 'buyer' | 'seller';
  current_version_id: string | null; accepted_version_id: string | null; current_determination_id: string | null; amendment_pending: boolean;
  dispute_hold: boolean; final_qty_kg: string | null; accepted_at: string | null; claim_window_ends_at: string | null;
  cancel_requested_by_org_id: string | null; buyer_org_id: string; seller_org_id: string; eway_bill_missing_at: string | null;
  dispatched_at: string | null; received_at: string | null; quantity_final_at: string | null; completed_at: string | null; created_at: string }
interface Version { id: string; version_no: number; kind: string; proposed_by_org_id: string; qty_kg: string; price_paise_per_kg: string;
  tolerance_bps: number; terms: { quality?: Record<string, string>; delivery?: Record<string, string> }; expires_at: string; content_hash: string;
  est_commission: { buyer: string; seller: string }; taxable_value_paise: string }
interface Determination { id: string; method: string; final_qty_kg: string; price_paise_per_kg: string; is_provisional: boolean; at: string }
interface Settlement { id: string; reported_amount_paise: string; method: string; status: string; settled_on: string; reported_by_org_id: string;
  payer_org_id: string; notice: string }
interface Obligation { deal_id: string; side: string; status: string; accrued_paise: string; provisional: boolean }
interface Confirmation { type: string; version_id: string; side: 'buyer' | 'seller'; at: string }
interface Contact { organization: { legal_name: string; city: string | null; district: string | null; state: string | null; pincode: string | null };
  contacts: { name: string; email: string; mobile: string | null }[] }

const terms = dealTerms;


function DealView() {
  const { id } = useParams<{ id: string }>();
  const { session, org, loading } = useOrgSelection('deals');
  const orgId = org?.org_id;

  // The deal, its versions and confirmations render together; determinations, settlements and commission load on their own.
  const coreLoader = useCallback(async () => {
    const [deal, versions, confirmations] = await Promise.all([api<Deal>(`/deals/${id}`, { orgId }),
      api<Version[]>(`/deals/${id}/versions`, { orgId }), api<Confirmation[]>(`/deals/${id}/confirmations`, { orgId })]);
    return { deal, versions, confirmations };
  }, [id, orgId]);
  const detLoader = useCallback(() => api<{ determinations: Determination[] }>(`/deals/${id}/determinations`, { orgId }), [id, orgId]);
  const settlementLoader = useCallback(() => api<{ records: Settlement[] }>(`/deals/${id}/settlements`, { orgId }), [id, orgId]);
  const core = useLoad(orgId ? coreLoader : null);
  const dets = useLoad(orgId ? detLoader : null);
  const settlements = useLoad(orgId ? settlementLoader : null);
  // commission:read is owner / finance staff only (§5.8): don't ask for it without the permission.
  const commissionLoader = useCallback(() => api<Obligation[]>('/commission/obligations', { orgId }), [orgId]);
  const obligations = useLoad(orgId && can(org, 'commission:read') ? commissionLoader : null);
  const [contact, setContact] = useState<Contact | null>(null);

  const reloadAll = useCallback(async () => {
    await Promise.all([core.reload(), dets.reload(), settlements.reload(), obligations.reload()]);
  }, [core, dets, settlements, obligations]);
  const { busy, error, notice, run, setError } = useAction(reloadAll);
  const { confirm, askReason, dialog: confirmDialog } = useConfirm();

  if (!orgId || !core.data) {
    return (
      <OrgGate loading={loading} error={session.error} org={org} empty="None of your organizations takes part in deals.">
        {core.error ? <p className="card error" role="alert">{core.error}</p> : <p className="muted">Loading…</p>}
      </OrgGate>);
  }

  const { deal, versions, confirmations } = core.data;
  const post = (path: string, key: string, body: object = {}) => api(`/deals/${id}${path}`, { method: 'POST', orgId, idempotencyKey: key, ...json(body) });
  /** Form checks can throw before anything is sent (bad quantity, missing evidence); report that like any other error. */
  const guarded = (fn: () => void | Promise<void>) => { Promise.resolve().then(fn).catch((e) => setError(e instanceof Error ? e.message : String(e))); };
  const hash = (h: string) => <><br />Content hash: <code className="break-all text-xs">{h}</code></>;

  const mayPropose = can(org, 'deal:propose');
  const mayAccept = can(org, 'deal:accept');
  const mayReport = can(org, 'settlement:report');
  const current = versions.find((v) => v.id === deal.current_version_id) ?? null;
  const inForce = versions.find((v) => v.id === deal.accepted_version_id) ?? null;
  const myOrg = deal.my_side === 'buyer' ? deal.buyer_org_id : deal.seller_org_id;
  const det = dets.data?.determinations.find((d) => d.id === deal.current_determination_id) ?? null;
  const acceptType = deal.status === 'negotiating' ? 'terms_accept' : 'amendment_accept';
  const acceptedBy = (side: 'buyer' | 'seller') => Boolean(current && confirmations.some((c) => c.version_id === current.id && c.type === acceptType && c.side === side));
  const iAccepted = acceptedBy(deal.my_side);
  const theyAccepted = acceptedBy(deal.my_side === 'buyer' ? 'seller' : 'buyer');
  const obligation = obligations.data?.find((o) => o.deal_id === deal.id) ?? null;
  const commissionBadge = !can(org, 'commission:read') ? 'Not visible to your role'
    : obligations.error ? 'Could not be loaded'
    : obligation ? `${label(COMMISSION_STATUS, obligation.status)}${obligation.status === 'accrued'
      ? ` · ${formatRupees(obligation.accrued_paise)}${obligation.provisional ? ' (provisional)' : ''}` : ''}`
    : obligations.loading ? 'Loading…' : 'None yet (created at acceptance)';

  /** Checks the form and its files first; uploads only then, so a refused form leaves no unused upload. */
  async function evidence(form: HTMLFormElement): Promise<string[]> {
    return uploadFiles(orgId!, 'evidence', requireFiles(filesIn(form, 'evidence'), { what: 'evidence photo or document' }));
  }

  return (
    <div className="space-y-6">
      {confirmDialog}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm"><Link className="muted hover:underline" href={orgHref('/deals?view=orders', orgId)}>Orders</Link> <span className="muted">/</span> {deal.deal_code}</p>
          <h1 className="mt-1 text-[26px] font-bold">Order #{deal.deal_code}</h1>
          <p className="muted">UCO{(inForce ?? current) ? ` · ${(inForce ?? current)!.qty_kg} kg` : ''} · you are the {deal.my_side}</p>
        </div>
        <StatusBadge domain="deal" status={deal.status} className="px-3 py-1 text-sm" />

      </div>
      {deal.status !== 'negotiating' && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="card">
            <h2 className="panel-title mb-5">Order tracking</h2>
            <Timeline steps={dealSteps(deal.status).map((s, i) => ({ ...s,
              sub: formatDate([deal.accepted_at, deal.dispatched_at, deal.received_at, deal.quantity_final_at, deal.completed_at][i]) || undefined }))} />
            <h3 className="mb-2 mt-6 font-semibold">Order details</h3>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {[['Your side', deal.my_side === 'buyer' ? 'Buyer' : 'Seller'],
                ['Counterparty', deal.accepted_at ? 'Shown in Counterparty contact below' : '—'],
                ['Agreed price', inForce ? `${formatRupees(inForce.price_paise_per_kg)} / kg` : '—'],
                ['Quantity', inForce ? `${inForce.qty_kg} kg${deal.final_qty_kg ? ` (final ${deal.final_qty_kg} kg)` : ''}` : '—'],
                ['Total value (excl. GST)', inForce ? formatRupees(inForce.taxable_value_paise) : '—'],
                ['Accepted on', formatDateTime(deal.accepted_at) || '—']].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b py-1.5" style={{ borderColor: 'var(--border)' }}><dt className="muted">{k}</dt><dd className="font-semibold">{v}</dd></div>))}
            </dl>
          </section>
          <section className="card space-y-3">
            <h2 className="panel-title">Shortcuts</h2>
            <Link className="btn btn-secondary btn-block justify-start" href={orgHref('/documents', orgId)}><Icon name="file" size={17} />View documents</Link>
            {deal.accepted_at && <a className="btn btn-secondary btn-block justify-start" href="#contact"><Icon name="team" size={17} />Counterparty contact</a>}
            <a className="btn btn-secondary btn-block justify-start" href="#settlement"><Icon name="rupee" size={17} />Settlement records</a>
            <p className="text-xs muted">Tracking follows the DealPass status and its dispatch and receipt evidence; live transport tracking is not part of the pilot.</p>
          </section>
        </div>)}
      <section className="card flex flex-wrap gap-2" aria-label="Status">
        <span className="chip">Deal: <StatusBadge domain="deal" status={deal.status} /></span>
        <span className="chip">Settlement (offline, between parties): <StatusBadge domain="settlement" status={deal.settlement_status} /></span>
        <span className="chip">COSMY Group commission, your side: {commissionBadge}</span>
        {deal.dispute_hold && <span className="chip">On hold: a dispute is open</span>}
        {deal.eway_bill_missing_at && <span className="chip">E-way bill missing at dispatch: flagged for COSMY Group Compliance (P-10)</span>}
        {deal.status !== 'negotiating' && <span className="chip">Quality: {humanize(deal.quality_status)}</span>}
      </section>
      <p className="muted text-sm">You are the {deal.my_side}. Settlement happens directly between the parties; COSMY Group never holds or routes it.</p>
      <Alerts error={error} notice={notice} />
      <SectionError what="the commission status" error={obligations.error} />

      {current && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{deal.status === 'negotiating' ? 'Latest proposal' : deal.amendment_pending ? 'Amendment waiting for a decision' : 'Terms in force'} (version {current.version_no}, {current.kind})</h2>
          <p>{current.qty_kg} kg × {formatRupees(current.price_paise_per_kg)}/kg = {formatRupees(current.taxable_value_paise)} (excl. GST) · tolerance {current.tolerance_bps / 100}%</p>
          <p className="muted">{terms(current.terms)}</p>
          <p className="muted">Estimated COSMY Group commission, your side: {formatRupees(deal.my_side === 'buyer' ? current.est_commission.buyer : current.est_commission.seller)}
            {' '}· proposed by {current.proposed_by_org_id === myOrg ? 'you' : 'the other party'} · expires {formatDateTime(current.expires_at)}</p>
          <p className="break-all text-xs">Content hash (what you accept): <code>{current.content_hash}</code></p>
          {(deal.status === 'negotiating' || deal.amendment_pending) && (
            <p>Accepted by: {iAccepted ? 'you' : 'not you yet'} · {theyAccepted ? 'the other party' : 'not the other party yet'}. Both owners must accept this same version.</p>)}
          {deal.status === 'negotiating' && (
            <div className="flex flex-wrap gap-2">
              {mayAccept && !iAccepted && <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: `Accept version ${current.version_no}?`, confirmLabel: 'Accept these terms',
                  description: <>{current.qty_kg} kg at {formatRupees(current.price_paise_per_kg)}/kg. This is binding when both owners accept the same version.{hash(current.content_hash)}</> })) {
                  void run('accept', (k) => post('/accept', k, { version_id: current.id, content_hash: current.content_hash }), 'Your acceptance is recorded.');
                }
              }}>Accept these terms</button>}
              {!mayAccept && <p className="muted">Only the owner can accept terms.</p>}
              {mayPropose && current.proposed_by_org_id !== myOrg && <button className="btn" disabled={busy} onClick={async () => {
                const reason = await askReason({ title: 'Reject this proposal?', description: 'The negotiation ends.', label: 'Reason for rejecting',
                  optional: true, confirmLabel: 'Reject proposal', tone: 'danger' });
                if (reason !== null) void run('reject', (k) => post('/reject', k, reason ? { reason } : {}), 'Rejected.');
              }}>Reject</button>}
              {mayPropose && current.proposed_by_org_id === myOrg && !theyAccepted && <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: 'Withdraw your proposal?', description: 'The negotiation ends.', confirmLabel: 'Withdraw', tone: 'danger' })) void run('withdraw', (k) => post('/withdraw', k), 'Withdrawn.');
              }}>Withdraw</button>}
            </div>)}
          {mayPropose && deal.status === 'negotiating' && current.proposed_by_org_id !== myOrg && (
            <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              void run('counter', (k) => post('/counter', k, { version_id: current.id, qty_kg: parseKg(String(f.get('qty'))),
                price_paise_per_kg: parseRupees(String(f.get('price')), 'price per kg'), terms: current.terms }), 'Counter-proposal sent.');
            }}>
              <label>Counter quantity (kg)<input className="input" name="qty" required pattern={KG_PATTERN} defaultValue={current.qty_kg} /></label>
              <label>Counter price (₹/kg)<input className="input" name="price" required pattern={RUPEE_PATTERN} /></label>
              <button className="btn self-end" disabled={busy}>Counter</button>
            </form>)}
          {mayAccept && deal.amendment_pending && (
            <div className="flex flex-wrap gap-2">
              {!iAccepted && <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: `Accept amendment version ${current.version_no}?`, confirmLabel: 'Accept amendment',
                  description: <>It takes effect when both owners accept it.{hash(current.content_hash)}</> })) {
                  void run('amend-accept', (k) => post(`/amendments/${current.id}/accept`, k, { content_hash: current.content_hash }), 'Amendment acceptance recorded.');
                }
              }}>Accept amendment</button>}
              <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: 'Decline this amendment?', description: 'The terms in force stay as they are.', confirmLabel: 'Decline amendment', tone: 'danger' })) {
                  void run('amend-decline', (k) => post(`/amendments/${current.id}/decline`, k), 'Amendment declined.');
                }
              }}>Decline</button>
            </div>)}
        </section>)}

      {deal.accepted_at && (
        <section className="card space-y-2 text-sm" id="contact">
          <h2 className="font-semibold">Counterparty contact</h2>
          {contact ? (<div><p><strong>{contact.organization.legal_name}</strong> · {[contact.organization.city, contact.organization.district, contact.organization.state].filter(Boolean).join(', ')}</p>
            <ul>{contact.contacts.map((c) => <li key={c.email}>{c.name} · {c.email}{c.mobile ? ` · ${c.mobile}` : ''}</li>)}</ul>
            <p className="muted text-xs">Each view is recorded.</p></div>)
            : <button className="btn" disabled={busy} onClick={() => void run('contact',
              async () => setContact(await api<Contact>(`/deals/${id}/counterparty-contact`, { orgId })), 'Contact shown.')}>Show contact (recorded)</button>}
        </section>)}

      {mayPropose && deal.status === 'accepted' && deal.my_side === 'seller' && !deal.dispute_hold && (
        <form className="card grid gap-2 text-sm sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
          guarded(async () => { // check everything and confirm before any file is uploaded
            const qty = parseKg(String(f.get('qty')), 'dispatched quantity');
            const eway = String(f.get('eway') ?? '').trim();
            if (eway && !/^\d{12}$/.test(eway)) throw new ClientError('The e-way bill number has 12 digits.');
            const files = requireFiles(filesIn(form, 'evidence'), { what: 'evidence photo or document' });
            if (!(await confirm({ title: `Record dispatch of ${qty} kg?`, confirmLabel: 'Record dispatch',
              description: eway ? undefined : 'No e-way bill number was entered. COSMY Group Compliance will be told.' }))) return;
            void run('dispatch', async (k) => post('/dispatch', k, { qty_kg: qty, evidence_file_ids: await uploadFiles(orgId, 'evidence', files),
              ...(eway ? { eway_bill_no: eway } : {}) }), 'Dispatch recorded.');
          });
        }}>
          <h2 className="font-semibold sm:col-span-2">Record dispatch</h2>
          <label>Dispatched (kg)<input className="input" name="qty" required pattern={KG_PATTERN} defaultValue={inForce?.qty_kg} /></label>
          <label>E-way bill number (12 digits)<input className="input" name="eway" pattern="\d{12}" /></label>
          <label className="sm:col-span-2">Evidence (weighbridge slip, photos)<input className="input" type="file" name="evidence" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          <button className="btn sm:col-span-2" disabled={busy}>Dispatch</button>
        </form>)}

      {mayPropose && deal.status === 'dispatched' && deal.my_side === 'buyer' && !deal.dispute_hold && (
        <form className="card grid gap-2 text-sm sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
          guarded(async () => {
            const qty = parseKg(String(f.get('qty')), 'received quantity');
            const files = requireFiles(filesIn(form, 'evidence'), { what: 'evidence photo or document' });
            if (!(await confirm({ title: `Record receipt of ${qty} kg?`, confirmLabel: 'Confirm receipt' }))) return;
            void run('receive', async (k) => post('/receive', k, { qty_kg: qty, evidence_file_ids: await uploadFiles(orgId, 'evidence', files) }),
              'Receipt recorded.');
          });
        }}>
          <h2 className="font-semibold sm:col-span-2">Record receipt</h2>
          <label>Received (kg)<input className="input" name="qty" required pattern={KG_PATTERN} /></label>
          <label>Evidence (weighbridge slip, photos)<input className="input" type="file" name="evidence" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          <button className="btn sm:col-span-2" disabled={busy}>Confirm receipt</button>
        </form>)}

      {mayAccept && deal.status === 'accepted' && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Cancel before dispatch</h2>
          {deal.cancel_requested_by_org_id && deal.cancel_requested_by_org_id !== myOrg
            ? <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: 'Agree to cancel this deal?', description: 'The reservation is released.', confirmLabel: 'Agree to cancel', tone: 'danger' })) void run('cancel-agree', (k) => post('/cancel-agree', k), 'Deal cancelled; the reservation is released.');
              }}>Agree to cancel</button>
            : deal.cancel_requested_by_org_id ? <p className="muted">You asked to cancel. The other party must agree; COSMY Group Compliance has been told.</p>
            : <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => {
                e.preventDefault(); const f = new FormData(e.currentTarget);
                void run('cancel-request', (k) => post('/cancel-request', k, { reason_code: String(f.get('code')), reason: String(f.get('reason')).trim() }), 'Cancel request sent.');
              }}>
                <select className="input" name="code" aria-label="Reason code"><option value="logistics">Logistics</option><option value="seller_stock_issue">Seller stock issue</option>
                  <option value="buyer_changed_requirement">Buyer changed requirement</option><option value="price_disagreement">Price disagreement</option><option value="other">Other</option></select>
                <input className="input" name="reason" required minLength={5} placeholder="Reason" aria-label="Reason" />
                <button className="btn" disabled={busy}>Ask to cancel</button>
              </form>}
        </section>)}

      {['received', 'quantity_final'].includes(deal.status) && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">Quantity and quality</h2>
          <SectionError what="the quantity determination" error={dets.error} />
          {det && <p>Current determination: <strong>{det.final_qty_kg} kg</strong> ({humanize(det.method)}{det.is_provisional ? ', provisional' : ''}) at {formatRupees(det.price_paise_per_kg)}/kg</p>}
          {deal.claim_window_ends_at && <p className="muted">Claim window ends {formatDateTime(deal.claim_window_ends_at)}.</p>}
          {mayAccept && (
            <form className="flex flex-wrap gap-2" onSubmit={(e) => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              void run('qty-confirm', (k) => post('/quantity/confirm', k, { qty_kg: parseKg(String(f.get('qty'))), expected_determination_id: deal.current_determination_id }) as
                Promise<{ agreed?: boolean; closed_dispute_ids?: string[]; appeals_withdrawn?: string[] }>,
                (r) => !r.agreed ? 'Your figure is recorded; it becomes final when both sides confirm the same figure.'
                  : r.appeals_withdrawn?.length ? 'Both sides agreed. The quantity is final and the pending appeal is withdrawn by agreement (§11.18).'
                  : r.closed_dispute_ids?.length ? 'Both sides agreed. The quantity is final and the automatic quantity dispute is closed by agreement (SPEC-44).'
                  : 'Both sides agreed. The quantity is final.');
            }}>
              <input className="input" style={{ maxWidth: 200 }} name="qty" required pattern={KG_PATTERN} placeholder="Agreed kg" aria-label="Agreed quantity" />
              <button className="btn" disabled={busy}>Confirm this quantity</button>
            </form>)}
          {deal.my_side === 'buyer' && deal.quality_status === 'pending' && (
            <div className="space-y-2">
              {mayAccept && <button className="btn" disabled={busy} onClick={async () => {
                if (await confirm({ title: 'Accept the quality of this delivery?', confirmLabel: 'Accept quality' })) void run('quality-accept', (k) => post('/quality/accept', k), 'Quality accepted.');
              }}>Accept quality</button>}
              {mayPropose && (
                <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => {
                  e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
                  guarded(async () => {
                    if (!(await confirm({ title: 'Open a quality dispute?', confirmLabel: 'Open dispute', tone: 'danger',
                      description: 'COSMY Group reviews it with both parties. The deal cannot complete while the dispute is open.' }))) return;
                    await run('quality-dispute', async (k) => post('/quality/dispute', k, { reason: String(f.get('reason')).trim(), evidence_file_ids: await evidence(form) }),
                      'Quality dispute opened.');
                  });
                }}>
                  <input className="input" name="reason" required minLength={5} placeholder="What is wrong with the quality?" aria-label="Quality problem" />
                  <input className="input" type="file" name="evidence" multiple accept="image/jpeg,image/png,image/webp,application/pdf" aria-label="Evidence" />
                  <button className="btn" disabled={busy}>Dispute quality</button>
                </form>)}
            </div>)}
          {mayAccept && deal.status === 'quantity_final' && det && !det.is_provisional && inForce && ['accepted', 'adjusted'].includes(deal.quality_status) && !deal.dispute_hold && (
            <button className="btn" disabled={busy} onClick={async () => {
              if (await confirm({ title: 'Waive the rest of the claim window?', confirmLabel: 'Waive claim window', tone: 'danger',
                description: `For your organization. After both sides waive, quantity, quality and non-delivery claims are no longer possible on this determination (${det.final_qty_kg} kg). Appeal rights on resolved disputes and commission disputes are not affected.` })) {
                void run('waiver', (k) => post('/claim-waiver', k, { determination_id: det.id, content_hash: inForce.content_hash }), 'Your waiver is recorded.');
              }
            }}>Waive the claim window</button>)}
        </section>)}

      {mayPropose && ['accepted', 'dispatched', 'received', 'quantity_final'].includes(deal.status) && !deal.amendment_pending && (
        <form className="card grid gap-2 text-sm sm:grid-cols-3" onSubmit={(e) => {
          e.preventDefault(); const f = new FormData(e.currentTarget);
          void run('amend', (k) => {
            const body: Record<string, string> = {};
            const price = String(f.get('price') ?? '').trim();
            const qty = String(f.get('qty') ?? '').trim();
            if (price) body.price_paise_per_kg = parseRupees(price, 'new price per kg');
            if (deal.status !== 'quantity_final' && qty) body.qty_kg = parseKg(qty, 'new quantity');
            if (Object.keys(body).length === 0) throw new ClientError('Enter a new price or a new quantity to propose an amendment.');
            return post('/amendments', k, body);
          }, 'Amendment proposed; both sides must accept it.');
        }}>
          <h2 className="font-semibold sm:col-span-3">Propose an amendment {deal.status === 'quantity_final' ? '(price only now)' : ''}</h2>
          <label>New price (₹/kg)<input className="input" name="price" pattern={RUPEE_PATTERN} /></label>
          {deal.status !== 'quantity_final' && <label>New quantity (kg)<input className="input" name="qty" pattern={KG_PATTERN} /></label>}
          <button className="btn self-end" disabled={busy}>Propose</button>
        </form>)}

      {deal.accepted_at && (
        <section className="card space-y-3 text-sm" id="settlement">
          <h2 className="font-semibold">Settlement (offline, between parties)</h2>
          <p className="muted">Reported by the parties. COSMY Group does not process, hold or verify these funds, and settlement never changes COSMY Group commission.</p>
          <SectionError what="settlement reports" error={settlements.error} />
          <ul className="space-y-1">{(settlements.data?.records ?? []).map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2">{formatRupees(s.reported_amount_paise)} · {sentenceCase(s.method)} · {formatDate(s.settled_on)} · <StatusBadge domain="settlement" status={s.status} />
              {mayReport && s.status === 'reported' && s.reported_by_org_id !== myOrg && <>
                <button className="btn" disabled={busy} onClick={async () => {
                  if (await confirm({ title: `Confirm ${formatRupees(s.reported_amount_paise)} settled on ${s.settled_on}?`, confirmLabel: 'Confirm settlement',
                    description: 'You confirm the other party’s report of an offline payment. COSMY Group does not handle these funds.' })) {
                    void run(`confirm-${s.id}`, (k) => api(`/settlements/${s.id}/confirm`, { method: 'POST', orgId, idempotencyKey: k }), 'Confirmed.');
                  }
                }}>Confirm</button>
                <button className="btn" disabled={busy} onClick={async () => {
                  const note = await askReason({ title: 'Contest this settlement report?', description: 'A dispute is opened for COSMY Group to review.',
                    label: 'Why do you contest it?', confirmLabel: 'Contest report', tone: 'danger' });
                  if (note) void run(`contest-${s.id}`, (k) => api(`/settlements/${s.id}/contest`, { method: 'POST', orgId, idempotencyKey: k, ...json({ note }) }), 'Contested; a dispute is open.');
                }}>Contest</button></>}
            </li>))}</ul>
          {mayReport && (
            <form className="grid gap-2 sm:grid-cols-5" onSubmit={(e) => {
              e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
              void run('settlement', (k) => {
                const ref = String(f.get('ref') ?? '').trim();
                return api(`/deals/${id}/settlements`, { method: 'POST', orgId, idempotencyKey: k, ...json({ amount_paise: parseRupees(String(f.get('amount'))),
                  method: String(f.get('method')), settled_on: String(f.get('date')), payer: String(f.get('payer')), ...(ref ? { reference_no: ref } : {}) }) });
              }, 'Settlement reported.').then((ok) => { if (ok) form.reset(); });
            }}>
              <input className="input" name="amount" required pattern={RUPEE_PATTERN} placeholder="Amount (₹)" aria-label="Amount" />
              <select className="input" name="method" aria-label="Method">{['NEFT', 'RTGS', 'IMPS', 'UPI', 'cheque', 'cash', 'other'].map((m) => <option key={m} value={m}>{sentenceCase(m)}</option>)}</select>
              <input className="input" type="date" name="date" required aria-label="Settled on" />
              <select className="input" name="payer" aria-label="Who paid"><option value="buyer">Buyer paid seller</option><option value="seller">Seller refunded buyer</option></select>
              <input className="input" name="ref" placeholder="Reference (optional)" aria-label="Reference" />
              <button className="btn sm:col-span-5" disabled={busy}>Report a settlement</button>
            </form>)}
        </section>)}

      <section className="card text-sm">
        <h2 className="font-semibold">Versions</h2>
        <ul className="space-y-1">{versions.map((v) => (
          <li key={v.id}>v{v.version_no} · {v.kind} · {v.qty_kg} kg × {formatRupees(v.price_paise_per_kg)}/kg · {v.id === deal.accepted_version_id ? 'in force' : ''}
            <span className="muted break-all text-xs"> {v.content_hash.slice(0, 16)}…</span></li>))}</ul>
      </section>
    </div>
  );
}

export default function DealPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DealView /></Suspense>;
}
