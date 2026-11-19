'use client';
import { FormEvent, Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';
import { uploadFile } from '@/lib/files';

// §13.8 DealPass page. Three separate badges with fixed labels (§9.2 rule 6): "Deal", "Settlement (offline, between parties)",
// "COSMY commission, your side". There is no combined "fully paid" indicator. Contacts appear only after both owners accept the
// same version and hash (B20), through their own audited endpoint.

interface Deal { id: string; deal_code: string; status: string; quality_status: string; settlement_status: string; my_side: 'buyer' | 'seller';
  current_version_id: string | null; accepted_version_id: string | null; current_determination_id: string | null; amendment_pending: boolean;
  dispute_hold: boolean; final_qty_kg: string | null; accepted_at: string | null; claim_window_ends_at: string | null;
  cancel_requested_by_org_id: string | null; buyer_org_id: string; seller_org_id: string; eway_bill_missing_at: string | null }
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

const DEAL_LABEL: Record<string, string> = { negotiating: 'Negotiating', accepted: 'Accepted', dispatched: 'Dispatched', received: 'Received',
  quantity_final: 'Quantity final', completed: 'Completed', rejected: 'Rejected', expired: 'Expired', withdrawn: 'Withdrawn', cancelled: 'Cancelled', voided: 'Voided' };
const SETTLEMENT_LABEL: Record<string, string> = { not_reported: 'Not reported', reported: 'Reported', partially_confirmed: 'Partially confirmed',
  confirmed: 'Confirmed', contested: 'Contested' };
const COMMISSION_LABEL: Record<string, string> = { pending: 'Pending (nothing accrued yet)', accrued: 'Accrued', reversed: 'Reversed (none due)',
  invoiced: 'Invoiced', due: 'Due', partially_paid: 'Partially paid', paid: 'Paid', waived: 'Waived', written_off: 'Written off' };

function rupees(paise: string): string {
  const p = BigInt(paise);
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? '-' : ''}₹${(a / 100n).toLocaleString('en-IN')}.${(a % 100n).toString().padStart(2, '0')}`;
}
function toPaise(rupeesText: string): string {
  const [r, p = ''] = rupeesText.trim().split('.');
  return (BigInt(r) * 100n + BigInt((p + '00').slice(0, 2))).toString();
}
const terms = (t: Version['terms']) => [...Object.entries(t.quality ?? {}), ...Object.entries(t.delivery ?? {})].map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ');

function DealView() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const orgId = useSearchParams().get('org') ?? '';
  const [deal, setDeal] = useState<Deal | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [dets, setDets] = useState<Determination[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [confirmations, setConfirmations] = useState<Confirmation[]>([]);
  const [obligation, setObligation] = useState<Obligation | null | 'hidden'>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [d, v, dt, s, c] = await Promise.all([api<Deal>(`/deals/${id}`, { orgId }), api<Version[]>(`/deals/${id}/versions`, { orgId }),
        api<{ determinations: Determination[] }>(`/deals/${id}/determinations`, { orgId }), api<{ records: Settlement[] }>(`/deals/${id}/settlements`, { orgId }),
        api<Confirmation[]>(`/deals/${id}/confirmations`, { orgId })]);
      setDeal(d); setVersions(v); setDets(dt.determinations); setSettlements(s.records); setConfirmations(c);
      try {
        const obl = await api<Obligation[]>('/commission/obligations', { orgId });
        setObligation(obl.find((o) => o.deal_id === id) ?? null);
      } catch { setObligation('hidden'); } // commission:read is owner / finance staff only (§5.8)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
      else setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    }
  }, [id, orgId, router]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); setNotice(ok); await load(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong.'); } finally { setBusy(false); }
  }
  const post = (path: string, body: object = {}) => api(`/deals/${id}${path}`, { method: 'POST', orgId, idempotent: true, body: JSON.stringify(body) });
  async function evidence(form: HTMLFormElement): Promise<string[]> {
    const files = (form.elements.namedItem('evidence') as HTMLInputElement).files;
    if (!files || files.length === 0) throw new ApiError(422, 'EVIDENCE_REQUIRED', 'Attach at least one evidence photo or document.');
    const ids: string[] = [];
    for (const f of Array.from(files)) ids.push(await uploadFile(orgId, 'evidence', f));
    return ids;
  }

  if (!deal) return <div className="space-y-4">{error ? <p className="card error" role="alert">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const current = versions.find((v) => v.id === deal.current_version_id) ?? null;
  const inForce = versions.find((v) => v.id === deal.accepted_version_id) ?? null;
  const myOrg = deal.my_side === 'buyer' ? deal.buyer_org_id : deal.seller_org_id;
  const det = dets.find((d) => d.id === deal.current_determination_id) ?? null;
  const acceptType = deal.status === 'negotiating' ? 'terms_accept' : 'amendment_accept';
  const acceptedBy = (side: 'buyer' | 'seller') => Boolean(current && confirmations.some((c) => c.version_id === current.id && c.type === acceptType && c.side === side));
  const iAccepted = acceptedBy(deal.my_side);
  const theyAccepted = acceptedBy(deal.my_side === 'buyer' ? 'seller' : 'buyer');
  const commissionBadge = obligation === 'hidden' ? 'Not visible to your role' : obligation ? `${COMMISSION_LABEL[obligation.status] ?? obligation.status}${
    obligation.status === 'accrued' ? ` · ${rupees(obligation.accrued_paise)}${obligation.provisional ? ' (provisional)' : ''}` : ''}` : 'None yet (created at acceptance)';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">DealPass {deal.deal_code}</h1>
        <Link className="btn" href={`/deals?org=${orgId}`}>All deals</Link>
      </div>
      <section className="card flex flex-wrap gap-2" aria-label="Status">
        <span className="chip">Deal: {DEAL_LABEL[deal.status] ?? deal.status}</span>
        <span className="chip">Settlement (offline, between parties): {SETTLEMENT_LABEL[deal.settlement_status] ?? deal.settlement_status}</span>
        <span className="chip">COSMY commission, your side: {commissionBadge}</span>
        {deal.dispute_hold && <span className="chip">On hold: a dispute is open</span>}
        {deal.eway_bill_missing_at && <span className="chip">E-way bill missing at dispatch: flagged for COSMY Compliance (P-10)</span>}
        {deal.status !== 'negotiating' && <span className="chip">Quality: {deal.quality_status}</span>}
      </section>
      <p className="muted text-sm">You are the {deal.my_side}. Settlement happens directly between the parties; COSMY never holds or routes it.</p>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}

      {current && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{deal.status === 'negotiating' ? 'Latest proposal' : deal.amendment_pending ? 'Amendment waiting for a decision' : 'Terms in force'} (version {current.version_no}, {current.kind})</h2>
          <p>{current.qty_kg} kg × {rupees(current.price_paise_per_kg)}/kg = {rupees(current.taxable_value_paise)} (excl. GST) · tolerance {current.tolerance_bps / 100}%</p>
          <p className="muted">{terms(current.terms)}</p>
          <p className="muted">Estimated COSMY commission, your side: {rupees(deal.my_side === 'buyer' ? current.est_commission.buyer : current.est_commission.seller)}
            {' '}· proposed by {current.proposed_by_org_id === myOrg ? 'you' : 'the other party'} · expires {new Date(current.expires_at).toLocaleString('en-IN')}</p>
          <p className="break-all text-xs">Content hash (what you accept): <code>{current.content_hash}</code></p>
          {(deal.status === 'negotiating' || deal.amendment_pending) && (
            <p>Accepted by: {iAccepted ? 'you' : 'not you yet'} · {theyAccepted ? 'the other party' : 'not the other party yet'}. Both owners must accept this same version.</p>)}
          {deal.status === 'negotiating' && (
            <div className="flex flex-wrap gap-2">
              {!iAccepted && <button className="btn" disabled={busy} onClick={() => {
                if (window.confirm(`Accept version ${current.version_no}: ${current.qty_kg} kg at ${rupees(current.price_paise_per_kg)}/kg?\n\nHash ${current.content_hash}\n\nThis is binding when both owners accept it.`)) {
                  void act(() => post('/accept', { version_id: current.id, content_hash: current.content_hash }), 'Your acceptance is recorded.');
                }
              }}>Accept these terms</button>}
              {current.proposed_by_org_id !== myOrg && <button className="btn" disabled={busy} onClick={() => {
                const reason = window.prompt('Reason for rejecting (optional, at least 5 characters)') ?? undefined;
                void act(() => post('/reject', reason && reason.trim().length >= 5 ? { reason } : {}), 'Rejected.');
              }}>Reject</button>}
              {current.proposed_by_org_id === myOrg && !theyAccepted && <button className="btn" disabled={busy} onClick={() => void act(() => post('/withdraw'), 'Withdrawn.')}>Withdraw</button>}
            </div>)}
          {deal.status === 'negotiating' && current.proposed_by_org_id !== myOrg && (
            <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault(); const f = new FormData(e.currentTarget);
              void act(() => post('/counter', { version_id: current.id, qty_kg: String(f.get('qty')), price_paise_per_kg: toPaise(String(f.get('price'))),
                terms: current.terms }), 'Counter-proposal sent.');
            }}>
              <label>Counter quantity (kg)<input className="input" name="qty" required pattern="\d+(\.\d{1,3})?" defaultValue={current.qty_kg} /></label>
              <label>Counter price (₹/kg)<input className="input" name="price" required pattern="\d+(\.\d{1,2})?" /></label>
              <button className="btn self-end" disabled={busy}>Counter</button>
            </form>)}
          {deal.amendment_pending && (
            <div className="flex flex-wrap gap-2">
              {!iAccepted && <button className="btn" disabled={busy} onClick={() => {
                if (window.confirm(`Accept amendment version ${current.version_no}?\n\nHash ${current.content_hash}`)) {
                  void act(() => post(`/amendments/${current.id}/accept`, { content_hash: current.content_hash }), 'Amendment acceptance recorded.');
                }
              }}>Accept amendment</button>}
              <button className="btn" disabled={busy} onClick={() => void act(() => post(`/amendments/${current.id}/decline`), 'Amendment declined.')}>Decline</button>
            </div>)}
        </section>)}

      {deal.accepted_at && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Counterparty contact</h2>
          {contact ? (<div><p><strong>{contact.organization.legal_name}</strong> · {[contact.organization.city, contact.organization.district, contact.organization.state].filter(Boolean).join(', ')}</p>
            <ul>{contact.contacts.map((c) => <li key={c.email}>{c.name} · {c.email}{c.mobile ? ` · ${c.mobile}` : ''}</li>)}</ul>
            <p className="muted text-xs">Each view is recorded.</p></div>)
            : <button className="btn" disabled={busy} onClick={() => void act(async () => setContact(await api<Contact>(`/deals/${id}/counterparty-contact`, { orgId })), 'Contact shown.')}>Show contact (recorded)</button>}
        </section>)}

      {deal.status === 'accepted' && deal.my_side === 'seller' && !deal.dispute_hold && (
        <form className="card grid gap-2 text-sm sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
          void act(async () => post('/dispatch', { qty_kg: String(f.get('qty')), evidence_file_ids: await evidence(form),
            ...(String(f.get('eway') ?? '').trim() ? { eway_bill_no: String(f.get('eway')).trim() } : {}) }), 'Dispatch recorded.');
        }}>
          <h2 className="font-semibold sm:col-span-2">Record dispatch</h2>
          <label>Dispatched (kg)<input className="input" name="qty" required pattern="\d+(\.\d{1,3})?" defaultValue={inForce?.qty_kg} /></label>
          <label>E-way bill number (12 digits)<input className="input" name="eway" pattern="\d{12}" /></label>
          <label className="sm:col-span-2">Evidence (weighbridge slip, photos)<input className="input" type="file" name="evidence" multiple accept="image/*,application/pdf" /></label>
          <button className="btn sm:col-span-2" disabled={busy}>Dispatch</button>
        </form>)}

      {deal.status === 'dispatched' && deal.my_side === 'buyer' && !deal.dispute_hold && (
        <form className="card grid gap-2 text-sm sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
          void act(async () => post('/receive', { qty_kg: String(f.get('qty')), evidence_file_ids: await evidence(form) }), 'Receipt recorded.');
        }}>
          <h2 className="font-semibold sm:col-span-2">Record receipt</h2>
          <label>Received (kg)<input className="input" name="qty" required pattern="\d+(\.\d{1,3})?" /></label>
          <label>Evidence (weighbridge slip, photos)<input className="input" type="file" name="evidence" multiple accept="image/*,application/pdf" /></label>
          <button className="btn sm:col-span-2" disabled={busy}>Confirm receipt</button>
        </form>)}

      {deal.status === 'accepted' && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">Cancel before dispatch</h2>
          {deal.cancel_requested_by_org_id && deal.cancel_requested_by_org_id !== myOrg
            ? <button className="btn" disabled={busy} onClick={() => void act(() => post('/cancel-agree'), 'Deal cancelled; the reservation is released.')}>Agree to cancel</button>
            : deal.cancel_requested_by_org_id ? <p className="muted">You asked to cancel. The other party must agree; COSMY Compliance has been told.</p>
            : <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => {
                e.preventDefault(); const f = new FormData(e.currentTarget);
                void act(() => post('/cancel-request', { reason_code: String(f.get('code')), reason: String(f.get('reason')) }), 'Cancel request sent.');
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
          {det && <p>Current determination: <strong>{det.final_qty_kg} kg</strong> ({det.method.replace(/_/g, ' ')}{det.is_provisional ? ', provisional' : ''}) at {rupees(det.price_paise_per_kg)}/kg</p>}
          {deal.claim_window_ends_at && <p className="muted">Claim window ends {new Date(deal.claim_window_ends_at).toLocaleString('en-IN')}.</p>}
          <form className="flex flex-wrap gap-2" onSubmit={(e) => {
            e.preventDefault(); const f = new FormData(e.currentTarget);
            void act(() => post('/quantity/confirm', { qty_kg: String(f.get('qty')), expected_determination_id: deal.current_determination_id }), 'Your figure is recorded; it becomes final when both sides confirm the same figure.');
          }}>
            <input className="input" style={{ maxWidth: 200 }} name="qty" required pattern="\d+(\.\d{1,3})?" placeholder="Agreed kg" aria-label="Agreed quantity" />
            <button className="btn" disabled={busy}>Confirm this quantity</button>
          </form>
          {deal.my_side === 'buyer' && deal.quality_status === 'pending' && (
            <div className="space-y-2">
              <button className="btn" disabled={busy} onClick={() => void act(() => post('/quality/accept'), 'Quality accepted.')}>Accept quality</button>
              <form className="grid gap-2 sm:grid-cols-3" onSubmit={(e) => {
                e.preventDefault(); const form = e.currentTarget; const f = new FormData(form);
                void act(async () => post('/quality/dispute', { reason: String(f.get('reason')), evidence_file_ids: await evidence(form) }), 'Quality dispute opened.');
              }}>
                <input className="input" name="reason" required minLength={5} placeholder="What is wrong with the quality?" aria-label="Quality problem" />
                <input className="input" type="file" name="evidence" multiple accept="image/*,application/pdf" aria-label="Evidence" />
                <button className="btn" disabled={busy}>Dispute quality</button>
              </form>
            </div>)}
          {deal.status === 'quantity_final' && det && !det.is_provisional && inForce && ['accepted', 'adjusted'].includes(deal.quality_status) && !deal.dispute_hold && (
            <button className="btn" disabled={busy} onClick={() => {
              if (window.confirm(`Waive the rest of the claim window for your organization?\n\nAfter both sides waive, quantity, quality and non-delivery claims are no longer possible on this determination (${det.final_qty_kg} kg). Appeal rights on resolved disputes and commission disputes are not affected.`)) {
                void act(() => post('/claim-waiver', { determination_id: det.id, content_hash: inForce.content_hash }), 'Your waiver is recorded.');
              }
            }}>Waive the claim window</button>)}
        </section>)}

      {['accepted', 'dispatched', 'received', 'quantity_final'].includes(deal.status) && !deal.amendment_pending && (
        <form className="card grid gap-2 text-sm sm:grid-cols-3" onSubmit={(e) => {
          e.preventDefault(); const f = new FormData(e.currentTarget);
          const body: Record<string, string> = {};
          if (String(f.get('price') ?? '').trim()) body.price_paise_per_kg = toPaise(String(f.get('price')));
          if (deal.status !== 'quantity_final' && String(f.get('qty') ?? '').trim()) body.qty_kg = String(f.get('qty')).trim();
          void act(() => post('/amendments', body), 'Amendment proposed; both sides must accept it.');
        }}>
          <h2 className="font-semibold sm:col-span-3">Propose an amendment {deal.status === 'quantity_final' ? '(price only now)' : ''}</h2>
          <label>New price (₹/kg)<input className="input" name="price" pattern="\d+(\.\d{1,2})?" /></label>
          {deal.status !== 'quantity_final' && <label>New quantity (kg)<input className="input" name="qty" pattern="\d+(\.\d{1,3})?" /></label>}
          <button className="btn self-end" disabled={busy}>Propose</button>
        </form>)}

      {deal.accepted_at && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">Settlement (offline, between parties)</h2>
          <p className="muted">Reported by the parties. COSMY does not process, hold or verify these funds, and settlement never changes COSMY commission.</p>
          <ul className="space-y-1">{settlements.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2">{rupees(s.reported_amount_paise)} · {s.method} · {s.settled_on} · <span className="chip">{s.status}</span>
              {s.status === 'reported' && s.reported_by_org_id !== myOrg && <>
                <button className="btn" disabled={busy} onClick={() => void act(() => api(`/settlements/${s.id}/confirm`, { method: 'POST', orgId, idempotent: true }), 'Confirmed.')}>Confirm</button>
                <button className="btn" disabled={busy} onClick={() => { const note = window.prompt('Why do you contest this report?'); if (note && note.trim().length >= 5) {
                  void act(() => api(`/settlements/${s.id}/contest`, { method: 'POST', orgId, idempotent: true, body: JSON.stringify({ note }) }), 'Contested; a dispute is open.'); } }}>Contest</button></>}
            </li>))}</ul>
          <form className="grid gap-2 sm:grid-cols-5" onSubmit={(e) => {
            e.preventDefault(); const f = new FormData(e.currentTarget);
            void act(() => api(`/deals/${id}/settlements`, { method: 'POST', orgId, idempotent: true, body: JSON.stringify({ amount_paise: toPaise(String(f.get('amount'))),
              method: String(f.get('method')), settled_on: String(f.get('date')), payer: String(f.get('payer')),
              ...(String(f.get('ref') ?? '').trim() ? { reference_no: String(f.get('ref')).trim() } : {}) }) }), 'Settlement reported.');
          }}>
            <input className="input" name="amount" required pattern="\d+(\.\d{1,2})?" placeholder="Amount (₹)" aria-label="Amount" />
            <select className="input" name="method" aria-label="Method">{['NEFT', 'RTGS', 'IMPS', 'UPI', 'cheque', 'cash', 'other'].map((m) => <option key={m}>{m}</option>)}</select>
            <input className="input" type="date" name="date" required aria-label="Settled on" />
            <select className="input" name="payer" aria-label="Who paid"><option value="buyer">Buyer paid seller</option><option value="seller">Seller refunded buyer</option></select>
            <input className="input" name="ref" placeholder="Reference (optional)" aria-label="Reference" />
            <button className="btn sm:col-span-5" disabled={busy}>Report a settlement</button>
          </form>
        </section>)}

      <section className="card text-sm">
        <h2 className="font-semibold">Versions</h2>
        <ul className="space-y-1">{versions.map((v) => (
          <li key={v.id}>v{v.version_no} · {v.kind} · {v.qty_kg} kg × {rupees(v.price_paise_per_kg)}/kg · {v.id === deal.accepted_version_id ? 'in force' : ''}
            <span className="muted break-all text-xs"> {v.content_hash.slice(0, 16)}…</span></li>))}</ul>
      </section>
    </div>
  );
}

export default function DealPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DealView /></Suspense>;
}
