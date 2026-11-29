'use client';
import { FormEvent, Suspense, useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, json } from '@/lib/api';
import { timeLeft, tonnes } from '@/lib/dashboard';
import { formatRupees, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN, rupeesInput } from '@/lib/format';
import { can } from '@/lib/permissions';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';

// Marketplace (reference screen 09): GET /marketplace/offers for verified buyers and approved aggregators. Cards are masked
// until a DealPass is accepted (SPEC-29, B20): no seller name, contact or lot code. "Place Bid" in the reference is a DealPass
// proposal here (POST /deals, §13.8; gap G-04): proposing is not accepting, each owner accepts the same version and hash.

interface Card { id: string; seller: string; qty_offered: string; min_order_kg: string | null; indicative_price_paise_per_kg: string;
  quality: Record<string, string> | null; uco_grade: string | null; delivery_terms: string | null; district: string | null; valid_until: string }
type Sort = 'price_asc' | 'price_desc' | 'qty_desc' | 'ending';

function ProposeForm({ offer, orgId, onCancel, onDone }: { offer: Card; orgId: string; onCancel: () => void; onDone: (dealId: string) => void }) {
  const { busy, error, run } = useAction();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '').trim();
    void run('propose', async (key) => {
      const quality: Record<string, string> = {};
      if (text('ffa')) quality.ffa_max_pct = text('ffa');
      if (text('moisture')) quality.moisture_max_pct = text('moisture');
      const delivery: Record<string, string> = { incoterm: text('incoterm') };
      if (text('by')) delivery.by = text('by');
      const r = await api<{ deal_id: string }>('/deals', { method: 'POST', orgId, idempotencyKey: key, ...json({ offer_id: offer.id,
        qty_kg: parseKg(text('qty')), price_paise_per_kg: parseRupees(text('price'), 'price per kg'), terms: { quality, delivery } }) });
      onDone(r.deal_id);
    }, 'Proposal sent.');
  }
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-xl border p-4 sm:grid-cols-3" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
      <p className="font-semibold sm:col-span-3">Propose a DealPass</p>
      <label className="text-sm">Quantity (kg)<input className="input mt-1" name="qty" required pattern={KG_PATTERN} defaultValue={offer.qty_offered} /></label>
      <label className="text-sm">Price (₹ / kg, excl. GST)<input className="input mt-1" name="price" required pattern={RUPEE_PATTERN} defaultValue={rupeesInput(offer.indicative_price_paise_per_kg)} /></label>
      <label className="text-sm">Deliver by<input className="input mt-1" type="date" name="by" /></label>
      <label className="text-sm">FFA max %<input className="input mt-1" name="ffa" pattern="\d{1,2}(\.\d{1,2})?" defaultValue={offer.quality?.ffa_max_pct ?? '5.0'} /></label>
      <label className="text-sm">Moisture max %<input className="input mt-1" name="moisture" pattern="\d{1,2}(\.\d{1,2})?" defaultValue={offer.quality?.moisture_max_pct ?? '1.0'} /></label>
      <label className="text-sm">Delivery<select className="input mt-1" name="incoterm" defaultValue="ex_works">
        <option value="ex_works">Ex works (buyer collects)</option><option value="delivered">Delivered to buyer</option></select></label>
      {error && <p className="error text-sm sm:col-span-3" role="alert">{error}</p>}
      <p className="text-xs muted sm:col-span-3">Proposing is not accepting: both owners then accept the same version and content hash. The seller&apos;s identity and contact are shared only after that.</p>
      <div className="flex gap-2 sm:col-span-3">
        <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send proposal'}</button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Marketplace() {
  const router = useRouter();
  const { session, org, loading } = useOrgSelection('marketplace');
  const orgId = org?.org_id;
  const [q, setQ] = useState<{ district?: string; min?: string }>({});
  const [grade, setGrade] = useState('');
  const [sort, setSort] = useState<Sort>('price_asc');
  const [open, setOpen] = useState<string | null>(null);
  const now = useMemo(() => new Date(), []);

  const loader = useCallback(() => {
    const p = new URLSearchParams();
    if (q.district) p.set('district', q.district);
    if (q.min) p.set('min_qty_kg', q.min);
    return api<Card[]>(`/marketplace/offers${p.size ? `?${p}` : ''}`, { orgId });
  }, [orgId, q]);
  const cards = useLoad(orgId ? loader : null);
  const grades = [...new Set((cards.data ?? []).map((c) => c.uco_grade).filter(Boolean))] as string[];
  const list = useMemo(() => {
    const rows = (cards.data ?? []).filter((c) => !grade || c.uco_grade === grade);
    const by: Record<Sort, (a: Card, b: Card) => number> = {
      price_asc: (a, b) => Number(BigInt(a.indicative_price_paise_per_kg) - BigInt(b.indicative_price_paise_per_kg)),
      price_desc: (a, b) => Number(BigInt(b.indicative_price_paise_per_kg) - BigInt(a.indicative_price_paise_per_kg)),
      qty_desc: (a, b) => Number(b.qty_offered) - Number(a.qty_offered),
      ending: (a, b) => a.valid_until.localeCompare(b.valid_until),
    };
    return [...rows].sort(by[sort]);
  }, [cards.data, grade, sort]);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setQ({ district: String(f.get('district') ?? '').trim() || undefined, min: String(f.get('min') ?? '').trim() || undefined });
  }

  return (
    <div>
      <div className="mb-6"><h1 className="text-[26px] font-bold">Marketplace</h1><p className="mt-1 text-[15px] muted">Browse verified UCO listings from aggregators</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="None of your organizations can browse offers. Verified buyers and approved aggregators can, through their owner or staff.">
        <section className="card card-flush">
          <form onSubmit={search} className="grid gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-5" style={{ borderColor: 'var(--border)' }}>
            <label className="text-xs font-semibold muted">Grade<select className="input mt-1" value={grade} onChange={(e) => setGrade(e.target.value)}>
              <option value="">All grades</option>{grades.map((g) => <option key={g} value={g}>Grade {g}</option>)}</select></label>
            <label className="text-xs font-semibold muted">Location (district)<input className="input mt-1" name="district" placeholder="Any" /></label>
            <label className="text-xs font-semibold muted">Quantity (at least, kg)<input className="input mt-1" name="min" pattern={KG_PATTERN} placeholder="Any" /></label>
            <label className="text-xs font-semibold muted">Sort<select className="input mt-1" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="price_asc">Best price</option><option value="price_desc">Highest price</option><option value="qty_desc">Largest quantity</option><option value="ending">Ending soon</option></select></label>
            <div className="flex items-end"><button className="btn btn-block"><Icon name="search" size={16} />Search</button></div>
          </form>
          <Alerts error={cards.error} />
          {cards.loading && !cards.data && <p className="p-5 muted">Loading…</p>}
          {cards.data && list.length === 0 && <EmptyState icon="marketplace" title="No offers match">Try another district or a smaller quantity.</EmptyState>}
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {list.map((c) => {
              const q2 = c.quality ?? {};
              const spec = [q2.ffa_max_pct && `FFA ≤ ${q2.ffa_max_pct}%`, q2.moisture_max_pct && `Moisture ≤ ${q2.moisture_max_pct}%`].filter(Boolean).join(' • ');
              return (
                <li key={c.id} className="p-4 md:px-6">
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="h-14 w-14 shrink-0 rounded-xl" style={{ background: 'linear-gradient(180deg,#f6c55a,#b8700f)' }} aria-hidden="true" />
                    <div className="min-w-[200px] flex-1">
                      <p className="text-[15px] font-semibold">UCO{c.uco_grade ? ` – Grade ${c.uco_grade}` : ''}</p>
                      {spec && <p className="text-sm muted">{spec}</p>}
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm" style={{ color: 'var(--text-2)' }}>
                        <span>{tonnes([c.qty_offered])} tonnes</span>
                        <span className="inline-flex items-center gap-1"><Icon name="mapPin" size={14} />{c.district ?? 'Location on request'}</span>
                        <span className="inline-flex items-center gap-1"><Icon name="shield" size={14} />{c.seller}</span>
                        {c.min_order_kg && <span>min. {c.min_order_kg} kg</span>}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[20px] font-bold">{formatRupees(c.indicative_price_paise_per_kg)} <span className="text-sm font-normal muted">/ kg</span></p>
                      <p className="text-xs muted">indicative · <span className="inline-flex items-center gap-1"><Icon name="clock" size={12} />{timeLeft(c.valid_until, now)}</span></p>
                    </div>
                    {can(org, 'deal:propose') && (
                      <button type="button" className="btn min-w-[120px]" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                        {open === c.id ? 'Close' : 'Propose'}</button>)}
                  </div>
                  {open === c.id && orgId && <ProposeForm offer={c} orgId={orgId} onCancel={() => setOpen(null)}
                    onDone={(id) => router.push(orgHref(`/deals/${id}`, orgId))} />}
                </li>);
            })}
          </ul>
        </section>
        <p className="mt-4 text-sm muted">Sellers are verified aggregators. Their identity and contact details are shared only when both sides accept a DealPass.</p>
      </OrgGate>
    </div>
  );
}

export default function MarketplacePage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Marketplace /></Suspense>;
}
