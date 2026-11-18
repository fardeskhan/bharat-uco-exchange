'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';

// §13.7 GET /marketplace/offers for verified buyers and approved aggregators. Cards are masked until a DealPass is
// accepted (SPEC-29, B20): no seller name, contact or lot code. Proposing a deal arrives with DealPass (M4).

interface MeOrg { org_id: string; org_type: string; legal_name: string; verification_status: string }
interface Card { id: string; seller: string; qty_offered: string; min_order_kg: string | null; indicative_price_paise_per_kg: string;
  quality: Record<string, unknown> | null; uco_grade: string | null; delivery_terms: string | null; district: string | null; valid_until: string }

function rupees(paise: string): string {
  const p = BigInt(paise);
  return `₹${(p / 100n).toLocaleString('en-IN')}.${(p % 100n).toString().padStart(2, '0')}`;
}

export default function Marketplace() {
  const router = useRouter();
  const [orgs, setOrgs] = useState<MeOrg[]>([]);
  const [org, setOrg] = useState<MeOrg | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [q, setQ] = useState<{ district?: string; min?: string }>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ organizations: MeOrg[] }>('/me');
        const eligible = me.organizations.filter((o) => o.org_type !== 'generator');
        setOrgs(eligible);
        setOrg(eligible[0] ?? null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
        else setError(e instanceof ApiError ? e.message : 'Something went wrong.');
      }
    })();
  }, [router]);

  const load = useCallback(async () => {
    if (!org) return;
    const p = new URLSearchParams();
    if (q.district) p.set('district', q.district);
    if (q.min) p.set('min_qty_kg', q.min);
    try {
      setError(null);
      setCards(await api<Card[]>(`/marketplace/offers${p.size ? `?${p}` : ''}`, { orgId: org.org_id }));
    } catch (e) {
      setCards([]);
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    }
  }, [org, q]);
  useEffect(() => { void load(); }, [load]);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setQ({ district: String(f.get('district') ?? '').trim() || undefined, min: String(f.get('min') ?? '').trim() || undefined });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Available UCO</h1>
        <div className="flex items-center gap-2">
          {orgs.length > 1 && <select className="input" aria-label="Organization" value={org?.org_id ?? ''}
            onChange={(e) => setOrg(orgs.find((o) => o.org_id === e.target.value) ?? null)}>
            {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.legal_name}</option>)}</select>}
          <Link className="btn" href="/dashboard">Dashboard</Link>
        </div>
      </div>
      <form onSubmit={search} className="card grid gap-3 sm:grid-cols-3">
        <input className="input" name="district" placeholder="District" aria-label="District" />
        <input className="input" name="min" pattern="\d+(\.\d{1,3})?" placeholder="At least (kg)" aria-label="Minimum quantity" />
        <button className="btn">Search</button>
      </form>
      {error && <p className="card error" role="alert">{error}</p>}
      <p className="muted text-sm">Sellers are verified aggregators. Their identity and contact details are shared only when both sides accept a DealPass.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {cards.map((c) => (
          <article key={c.id} className="card space-y-1 text-sm">
            <h2 className="font-semibold">{c.qty_offered} kg · {rupees(c.indicative_price_paise_per_kg)} / kg (indicative)</h2>
            <p>{c.seller}{c.district ? ` · ${c.district}` : ''}{c.uco_grade ? ` · grade ${c.uco_grade}` : ''}</p>
            {c.min_order_kg && <p>Minimum order {c.min_order_kg} kg</p>}
            {c.delivery_terms && <p>{c.delivery_terms}</p>}
            <p className="muted">Valid until {new Date(c.valid_until).toLocaleDateString('en-IN')}</p>
          </article>))}
        {cards.length === 0 && !error && <p className="muted">No offers match.</p>}
      </div>
    </div>
  );
}
