'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { tonnes, timeLeft } from '@/lib/dashboard';
import { ClientError } from '@/lib/errors';
import { formatDate, formatRupees, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN } from '@/lib/format';
import { can } from '@/lib/permissions';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';
import { StatusBadge, statusOf, useConfirm } from '@/components/ds';

// My listings (reference screens 10 and 11): the aggregator's marketplace offers (§13.7). An offer is availability only;
// stock is reserved when both parties accept a DealPass. "Bids" on the reference are DealPass proposals (gap G-04).

interface Lot { id: string; lot_code: string; status: string; qty_available: string; uco_grade: string | null; storage_location: string }
interface Offer { id: string; lot_code?: string; lot_id: string; status: string; qty_offered: string; min_order_kg: string | null; indicative_price_paise_per_kg: string;
  valid_until: string; district: string | null; delivery_terms: string | null; quality: Record<string, string> | null; open_proposals?: number; published_at: string | null }

const STEPS = ['Details', 'Quality', 'Pricing', 'Review'] as const;

function Stepper({ at }: { at: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-3">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2 text-sm font-semibold" style={{ color: i <= at ? 'var(--text)' : 'var(--muted)' }}>
          <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs"
            style={{ background: i < at ? 'var(--brand)' : i === at ? 'var(--brand-soft)' : '#fff', borderColor: i <= at ? 'var(--brand)' : 'var(--border-strong)', color: i < at ? '#fff' : 'inherit' }}>
            {i < at ? <Icon name="check" size={14} /> : i + 1}</span>{s}
          {i < STEPS.length - 1 && <span className="hidden h-px w-10 sm:block" style={{ background: 'var(--border-strong)' }} />}
        </li>))}
    </ol>
  );
}

function CreateListing({ orgId, lots, onDone }: { orgId: string; lots: Lot[]; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [v, setV] = useState({ lot_id: lots[0]?.id ?? '', qty: '', min: '', district: '', ffa: '5.0', moisture: '1.0', price: '', valid: '', terms: 'Ex works' });
  const { busy, error, run, setError } = useAction(onDone);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const lot = lots.find((l) => l.id === v.lot_id);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  function next(e: FormEvent) {
    e.preventDefault();
    try {
      if (step === 0) { if (!lot) throw new ClientError('Choose a lot.'); parseKg(v.qty, 'quantity'); if (v.min) parseKg(v.min, 'minimum order'); }
      if (step === 2) { parseRupees(v.price, 'price per kg'); if (!v.valid) throw new ClientError('Choose how long the offer is valid.'); }
      setError(null); setStep(step + 1);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }
  function save(publish: boolean) {
    void run('create-offer', async () => {
      const quality: Record<string, string> = {};
      if (v.ffa.trim()) quality.ffa_max_pct = v.ffa.trim();
      if (v.moisture.trim()) quality.moisture_max_pct = v.moisture.trim();
      const o = await api<{ id: string }>('/offers', { method: 'POST', orgId, ...json({ lot_id: v.lot_id, qty_offered: parseKg(v.qty), min_order_kg: v.min.trim() || undefined,
        indicative_price_paise_per_kg: parseRupees(v.price, 'price per kg'), quality, delivery_terms: v.terms.trim() || undefined, district: v.district.trim() || undefined,
        valid_until: new Date(`${v.valid}T23:59:00+05:30`).toISOString() }) });
      if (publish) await api(`/offers/${o.id}/publish`, { method: 'POST', orgId });
    }, publish ? 'Listing published. Verified buyers can now see it (without your name or contact details).' : 'Listing saved as a draft.');
  }

  return (
    <section className="card space-y-6">
      {confirmDialog}
      <div><h2 className="text-xl font-bold">Create UCO Listing</h2><p className="muted">List your available UCO for verified buyers</p></div>
      <Stepper at={step} />
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <form onSubmit={next} className="grid gap-4 sm:grid-cols-2">
        {step === 0 && (<>
          <div><label className="label" htmlFor="lot">Lot (stock) *</label>
            <select id="lot" className="input" value={v.lot_id} onChange={set('lot_id')} required>
              {lots.map((l) => <option key={l.id} value={l.id}>{l.lot_code}{l.uco_grade ? ` · Grade ${l.uco_grade}` : ''} · {l.qty_available} kg available</option>)}</select></div>
          <div><label className="label" htmlFor="qty">Quantity (kg) *</label><input id="qty" className="input" required pattern={KG_PATTERN} value={v.qty} onChange={set('qty')}
            placeholder={lot ? `up to ${lot.qty_available}` : ''} /></div>
          <div><label className="label" htmlFor="min">Minimum order (kg)</label><input id="min" className="input" pattern={KG_PATTERN} value={v.min} onChange={set('min')} /></div>
          <div><label className="label" htmlFor="district">Location (district)</label><input id="district" className="input" value={v.district} onChange={set('district')} placeholder="e.g. Aurangabad" /></div>
        </>)}
        {step === 1 && (<>
          <div><label className="label" htmlFor="ffa">FFA max %</label><input id="ffa" className="input" pattern="\d{1,2}(\.\d{1,2})?" value={v.ffa} onChange={set('ffa')} /></div>
          <div><label className="label" htmlFor="moisture">Moisture max %</label><input id="moisture" className="input" pattern="\d{1,2}(\.\d{1,2})?" value={v.moisture} onChange={set('moisture')} /></div>
          <p className="text-sm muted sm:col-span-2">Grade comes from the lot{lot?.uco_grade ? ` (Grade ${lot.uco_grade})` : ''}. Quality terms are confirmed in the DealPass both parties accept.</p>
        </>)}
        {step === 2 && (<>
          <div><label className="label" htmlFor="price">Indicative price (₹ / kg, excl. GST) *</label><input id="price" className="input" required pattern={RUPEE_PATTERN} value={v.price} onChange={set('price')} /></div>
          <div><label className="label" htmlFor="valid">Valid until *</label><input id="valid" type="date" className="input" required value={v.valid} onChange={set('valid')} /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="terms">Delivery terms</label><input id="terms" className="input" value={v.terms} onChange={set('terms')} /></div>
        </>)}
        {step === 3 && (
          <dl className="grid gap-3 text-sm sm:col-span-2 sm:grid-cols-2">
            {[['Lot', lot?.lot_code], ['Quantity', `${v.qty} kg`], ['Minimum order', v.min ? `${v.min} kg` : '—'], ['Location', v.district || '—'],
              ['Quality', `FFA ≤ ${v.ffa}% · Moisture ≤ ${v.moisture}%`], ['Indicative price', v.price ? `₹${v.price} / kg` : '—'], ['Valid until', v.valid ? formatDate(v.valid) : '—'], ['Delivery', v.terms]]
              .map(([k, val]) => <div key={k} className="rounded-lg bg-slate-50 p-3"><dt className="muted">{k}</dt><dd className="font-semibold">{val}</dd></div>)}
          </dl>)}
        <div className="flex flex-wrap gap-3 sm:col-span-2">
          {step > 0 && <button type="button" className="btn btn-secondary" onClick={() => setStep(step - 1)}><Icon name="chevronLeft" size={17} />Back</button>}
          {step < 3 ? <button className="btn flex-1">Next <Icon name="arrowRight" size={17} /></button> : (<>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => save(false)}>Save draft</button>
            <button type="button" className="btn flex-1" disabled={busy} onClick={async () => { if (await confirm({ title: 'Publish this listing?', confirmLabel: 'Publish listing',
              description: 'Verified buyers will be able to see it and send DealPass proposals.' })) save(true); }}>Publish listing</button>
          </>)}
        </div>
      </form>
    </section>
  );
}

interface ProposalRow { id: string; deal_code: string; status: string; offer_id: string | null; created_at: string;
  current_terms: { version_no: number; qty_kg: string; price_paise_per_kg: string; proposed_by: 'you' | 'counterparty'; expires_at: string } | null }

/** Reference screen 11 "Offers received": the DealPass proposals on this listing, best price first. Accepting happens on the
 *  DealPass page, where the owner confirms the exact version and content hash (§9.1). */
function OffersReceived({ orgId, offerId, basePaise }: { orgId: string; offerId: string; basePaise: string }) {
  const loader = useCallback(() => api<ProposalRow[]>('/deals?status=negotiating', { orgId }), [orgId]);
  const deals = useLoad(loader);
  const rows = (deals.data ?? []).filter((d) => d.offer_id === offerId && d.current_terms)
    .sort((a, b) => Number(BigInt(b.current_terms!.price_paise_per_kg) - BigInt(a.current_terms!.price_paise_per_kg)));
  const best = rows[0]?.current_terms?.price_paise_per_kg;
  return (
    <div>
      <h3 className="mb-2 font-semibold">Offers received</h3>
      {deals.error && <p className="error text-sm">{deals.error}</p>}
      {deals.data && rows.length === 0 && <p className="text-sm muted">No open proposals on this listing yet.</p>}
      <ul className="space-y-2">
        {rows.map((d) => {
          const t = d.current_terms!;
          const diff = BigInt(t.price_paise_per_kg) - BigInt(basePaise);
          return (
            <li key={d.id} className="flex flex-wrap items-center gap-3 rounded-xl border p-3" style={{ borderColor: t.price_paise_per_kg === best ? '#bfe3cb' : 'var(--border)' }}>
              <div className="min-w-[160px] flex-1">
                <p className="text-[17px] font-bold">{formatRupees(t.price_paise_per_kg)} <span className="text-sm font-normal muted">/ kg</span>
                  {t.price_paise_per_kg === best && <span className="badge badge-green ml-2">Best</span>}</p>
                <p className="text-sm muted">{d.deal_code} · {tonnes([t.qty_kg])} tonnes · v{t.version_no} by {t.proposed_by === 'you' ? 'you' : 'the buyer'}
                  {diff !== 0n && <> · {diff > 0n ? '+' : '−'}{formatRupees(diff < 0n ? -diff : diff)} vs your price</>}</p>
              </div>
              <Link className="btn btn-sm" href={orgHref(`/deals/${d.id}`, orgId)}>Review &amp; accept</Link>
              <Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${d.id}`, orgId)}>Negotiate</Link>
            </li>);
        })}
      </ul>
    </div>
  );
}

function Listings() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { session, org, loading } = useOrgSelection('inventory');
  const orgId = org?.org_id;
  const mayOffer = can(org, 'offer:manage');
  const creating = params.get('new') === '1';
  const focus = params.get('offer');
  const [status, setStatus] = useState('');
  const offersL = useCallback(() => api<Offer[]>(`/offers${status ? `?status=${status}` : ''}`, { orgId }), [orgId, status]);
  const lotsL = useCallback(() => api<Lot[]>('/lots?status=active', { orgId }), [orgId]);
  const offers = useLoad(orgId && mayOffer ? offersL : null);
  const lots = useLoad(orgId && mayOffer && creating ? lotsL : null);
  const { busy, error, notice, run } = useAction(offers.reload);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const setParam = (k: string, val: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (val === null) p.delete(k); else p.set(k, val);
    router.replace(`${pathname}?${p}`, { scroll: false });
  };
  const act = (id: string, what: 'publish' | 'pause' | 'close', done: string) => void run(`${what}-${id}`, () => api(`/offers/${id}/${what}`, { method: 'POST', orgId }), done);
  const now = new Date();
  const list = offers.data ?? [];
  const sel = list.find((x) => x.id === focus);

  return (
    <div>
      {confirmDialog}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-[26px] font-bold">My Listings</h1><p className="mt-1 text-[15px] muted">Your UCO offers on the Bharat UCO Exchange marketplace</p></div>
        {mayOffer && !creating && <button className="btn h-10 px-5" onClick={() => setParam('new', '1')}><Icon name="plus" size={18} />List UCO</button>}
      </div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Listings are for owners and staff of verified aggregators.">
        {!mayOffer ? <p className="card muted">Your role cannot manage listings.</p> : (
          <div className="space-y-6">
            <Alerts error={error} notice={notice} />
            {creating && (lots.data?.length === 0 ? (
              <section className="card"><EmptyState icon="box" title="No stock to list">Receive confirmed collections into a lot first. <Link className="underline" href={orgHref('/inventory', orgId)}>Open inventory</Link></EmptyState></section>
            ) : lots.data ? <CreateListing orgId={orgId!} lots={lots.data} onDone={() => { setParam('new', null); void offers.reload(); }} /> : <p className="muted">Loading…</p>)}
            {sel && (
              <section className="card space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 className="text-xl font-bold">Listing {sel.lot_code}</h2><p className="muted">UCO{sel.quality?.ffa_max_pct ? ` · FFA ≤ ${sel.quality.ffa_max_pct}%` : ''}{sel.quality?.moisture_max_pct ? ` · Moisture ≤ ${sel.quality.moisture_max_pct}%` : ''} ({tonnes([sel.qty_offered])} tonnes)</p></div>
                  <button className="btn btn-secondary btn-sm" onClick={() => setParam('offer', null)}>Close</button>
                </div>
                <dl className="grid gap-3 text-sm sm:grid-cols-4">
                  {[['Location', sel.district ?? '—'], ['Indicative price', `${formatRupees(sel.indicative_price_paise_per_kg)} / kg`], ['Proposals received', String(sel.open_proposals ?? 0)],
                    ['Valid until', formatDate(sel.valid_until)]].map(([k, val]) => <div key={k} className="rounded-lg bg-slate-50 p-3"><dt className="muted">{k}</dt><dd className="text-base font-semibold">{val}</dd></div>)}
                </dl>
                <OffersReceived orgId={orgId!} offerId={sel.id} basePaise={sel.indicative_price_paise_per_kg} />
              </section>)}
            <section className="card card-flush">
              <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                <h2 className="panel-title">Listings</h2>
                <select className="input max-w-[180px]" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">All statuses</option>{['draft', 'published', 'paused', 'closed', 'expired'].map((s) => <option key={s} value={s}>{statusOf('offer', s).label}</option>)}</select>
              </div>
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Lot</th><th>Quantity</th><th>Location</th><th>Price / kg</th><th>Proposals</th><th>Valid for</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {offers.error && <tr><td colSpan={8} className="error">{offers.error}</td></tr>}
                  {offers.loading && !offers.data && <tr><td colSpan={8} className="muted">Loading…</td></tr>}
                  {offers.data?.length === 0 && <tr><td colSpan={8} className="muted">No listings yet.</td></tr>}
                  {list.map((x) => (
                    <tr key={x.id}>
                      <td><button className="font-semibold underline-offset-2 hover:underline" onClick={() => setParam('offer', x.id)}>{x.lot_code}</button></td>
                      <td>{tonnes([x.qty_offered])} tonnes</td><td>{x.district ?? '—'}</td><td className="font-semibold">{formatRupees(x.indicative_price_paise_per_kg)}</td>
                      <td><span className="badge badge-green">{x.open_proposals ?? 0}</span></td>
                      <td>{x.status === 'published' ? <span className="badge badge-red"><Icon name="clock" size={13} />{timeLeft(x.valid_until, now)}</span> : formatDate(x.valid_until)}</td>
                      <td><StatusBadge domain="offer" status={x.status} /></td>
                      <td className="space-x-1 whitespace-nowrap">
                        {['draft', 'paused'].includes(x.status) && <button className="btn btn-sm" disabled={busy} onClick={() => act(x.id, 'publish', 'Listing published.')}>Publish</button>}
                        {x.status === 'published' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(x.id, 'pause', 'Listing paused.')}>Pause</button>}
                        {!['closed', 'expired'].includes(x.status) && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                          void confirm({ title: 'Close this listing?', description: 'It can no longer be published.', confirmLabel: 'Close listing', tone: 'danger' })
                            .then((yes) => { if (yes) act(x.id, 'close', 'Listing closed.'); });
                        }}>Close</button>}
                      </td>
                    </tr>))}
                </tbody>
              </table></div>
            </section>
          </div>)}
      </OrgGate>
    </div>
  );
}

export default function ListingsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Listings /></Suspense>;
}
