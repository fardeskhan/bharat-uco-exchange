'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, json } from '@/lib/api';
import { formatDate, formatRupees, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN, rupeesInput } from '@/lib/format';
import { can } from '@/lib/permissions';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, OrgPicker, PageHeader } from '@/components/ui';

// §13.7 GET /marketplace/offers for verified buyers and approved aggregators. Cards are masked until a DealPass is
// accepted (SPEC-29, B20): no seller name, contact or lot code. §13.8 POST /deals proposes version 1 from a card.

interface Card { id: string; seller: string; qty_offered: string; min_order_kg: string | null; indicative_price_paise_per_kg: string;
  quality: Record<string, unknown> | null; uco_grade: string | null; delivery_terms: string | null; district: string | null; valid_until: string }

/** Proposes version 1 of a DealPass (§13.8). Proposing is not accepting: each owner accepts the same version and hash afterwards. */
function ProposeForm({ offer, orgId, onDone }: { offer: Card; orgId: string; onDone: (dealId: string) => void }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  if (!open) return <button type="button" className="btn mt-2" onClick={() => setOpen(true)}>Propose a deal</button>;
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
    <form onSubmit={submit} className="mt-2 grid gap-2 sm:grid-cols-2">
      <label className="text-sm">Quantity (kg)<input className="input" name="qty" required pattern={KG_PATTERN} defaultValue={offer.qty_offered} /></label>
      <label className="text-sm">Price (₹ / kg, excl. GST)<input className="input" name="price" required pattern={RUPEE_PATTERN}
        defaultValue={rupeesInput(offer.indicative_price_paise_per_kg)} /></label>
      <label className="text-sm">FFA max %<input className="input" name="ffa" pattern="\d{1,2}(\.\d{1,2})?" defaultValue="5.0" /></label>
      <label className="text-sm">Moisture max %<input className="input" name="moisture" pattern="\d{1,2}(\.\d{1,2})?" defaultValue="1.0" /></label>
      <label className="text-sm">Delivery<select className="input" name="incoterm" defaultValue="ex_works">
        <option value="ex_works">Ex works (buyer collects)</option><option value="delivered">Delivered to buyer</option></select></label>
      <label className="text-sm">Deliver by<input className="input" type="date" name="by" /></label>
      {error && <p className="error text-sm sm:col-span-2" role="alert">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button className="btn" disabled={busy}>Send proposal</button>
        <button type="button" className="btn" style={{ background: 'var(--muted)' }} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

function Marketplace() {
  const router = useRouter();
  const { session, orgs, org, select, loading } = useOrgSelection('marketplace');
  const [q, setQ] = useState<{ district?: string; min?: string }>({});
  const orgId = org?.org_id;

  const loader = useCallback(() => {
    const p = new URLSearchParams();
    if (q.district) p.set('district', q.district);
    if (q.min) p.set('min_qty_kg', q.min);
    return api<Card[]>(`/marketplace/offers${p.size ? `?${p}` : ''}`, { orgId });
  }, [orgId, q]);
  const cards = useLoad(orgId ? loader : null);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setQ({ district: String(f.get('district') ?? '').trim() || undefined, min: String(f.get('min') ?? '').trim() || undefined });
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Available UCO">
        <OrgPicker orgs={orgs} org={org} onSelect={select} />
        {orgId && <Link className="btn" href={orgHref('/deals', orgId)}>Deals</Link>}
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </PageHeader>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="None of your organizations can browse offers. Verified buyers and approved aggregators can, through their owner or staff.">
        <form onSubmit={search} className="card grid gap-3 sm:grid-cols-3">
          <input className="input" name="district" placeholder="District" aria-label="District" />
          <input className="input" name="min" pattern={KG_PATTERN} placeholder="At least (kg)" aria-label="Minimum quantity" />
          <button className="btn">Search</button>
        </form>
        <Alerts error={cards.error} />
        <p className="muted text-sm">Sellers are verified aggregators. Their identity and contact details are shared only when both sides accept a DealPass.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {(cards.data ?? []).map((c) => (
            <article key={c.id} className="card space-y-1 text-sm">
              <h2 className="font-semibold">{c.qty_offered} kg · {formatRupees(c.indicative_price_paise_per_kg)} / kg (indicative)</h2>
              <p>{c.seller}{c.district ? ` · ${c.district}` : ''}{c.uco_grade ? ` · grade ${c.uco_grade}` : ''}</p>
              {c.min_order_kg && <p>Minimum order {c.min_order_kg} kg</p>}
              {c.delivery_terms && <p>{c.delivery_terms}</p>}
              <p className="muted">Valid until {formatDate(c.valid_until)}</p>
              {orgId && can(org, 'deal:propose') &&
                <ProposeForm offer={c} orgId={orgId} onDone={(id) => router.push(orgHref(`/deals/${id}`, orgId))} />}
            </article>))}
          {cards.data?.length === 0 && <p className="muted">No offers match.</p>}
          {cards.loading && !cards.data && <p className="muted">Loading…</p>}
        </div>
      </OrgGate>
    </div>
  );
}

export default function MarketplacePage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Marketplace /></Suspense>;
}
