'use client';
import { Suspense, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { formatRupees } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState, LineChart, Segmented } from '@/components/kit';
import { OrgGate } from '@/components/ui';

// Market rates and analytics (reference screen 13). Source: indicative prices of offers published on COSMY (UX-B1),
// aggregated with at least 3 sellers per period and state. Not verified market rates (gap G-06); no India map yet.

interface Prices { series: { date: string; avg_paise_per_kg: string; offers: number }[]; overall: { avg_paise_per_kg: string; change_pct: number | null } | null;
  by_state: { state: string; avg_paise_per_kg: string; change_pct: number | null }[]; min_sellers_per_bucket: number }
const WINDOWS = { '7D': 7, '30D': 30, '90D': 90, '1Y': 365 } as const;
type Win = keyof typeof WINDOWS;

function Market() {
  const { session, org, loading } = useOrgSelection('marketplace');
  const orgId = org?.org_id;
  const [win, setWin] = useState<Win>('30D');
  const loader = useCallback(() => api<Prices>(`/marketplace/indicative-prices?days=${WINDOWS[win]}`, { orgId }), [orgId, win]);
  const prices = useLoad(orgId ? loader : null);
  const p = prices.data;
  return (
    <div>
      <div className="mb-6"><h1 className="text-[26px] font-bold">UCO Market Rates (India)</h1>
        <p className="mt-1 text-[15px] muted">Indicative prices from offers published on Bharat UCO Exchange. Not a verified market rate.</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Price information is for verified buyers and aggregators.">
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
          <section className="card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-center gap-3">{p?.overall ? <><span className="text-[30px] font-bold">{formatRupees(p.overall.avg_paise_per_kg)}</span><span className="muted">/ kg · {win} average</span>
                {p.overall.change_pct != null && <span className={`badge ${p.overall.change_pct >= 0 ? 'badge-green' : 'badge-red'}`}>
                  <Icon name={p.overall.change_pct >= 0 ? 'arrowUp' : 'arrowDown'} size={13} />{Math.abs(p.overall.change_pct).toFixed(1)}%</span>}</> : <span className="panel-title">Average indicative price</span>}</p>
              <Segmented label="Period" options={Object.keys(WINDOWS) as Win[]} value={win} onChange={setWin} />
            </div>
            {prices.error ? <p className="mt-4 error">{prices.error}</p> : p && p.series.length > 0 ? (
              <div className="mt-4"><LineChart points={p.series.map((s) => ({ x: s.date, y: Number(s.avg_paise_per_kg) / 100 }))} height={280}
                format={(v) => `₹${v.toFixed(1)}`} valueFormat={(v) => `₹${v.toFixed(2)} / kg`} xLabel={(x) => new Date(x).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} /></div>
            ) : <EmptyState icon="analytics" title={prices.loading ? 'Loading prices…' : 'Not enough offers in this period'}>
                {!prices.loading && `A day is shown once at least ${p?.min_sellers_per_bucket ?? 3} different sellers have published offers, so no single seller's price is revealed.`}</EmptyState>}
          </section>
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">By state</h2>
            <table className="table">
              <thead><tr><th>State</th><th>Avg. rate (₹/kg)</th><th>Change ({win})</th></tr></thead>
              <tbody>
                {p?.by_state.length === 0 && <tr><td colSpan={3} className="muted">No state has offers from enough sellers yet.</td></tr>}
                {(p?.by_state ?? []).map((s) => (
                  <tr key={s.state}><td className="font-semibold">{s.state}</td><td>{formatRupees(s.avg_paise_per_kg)}</td>
                    <td>{s.change_pct == null ? <span className="badge">new</span> : <span className={`badge ${s.change_pct >= 0 ? 'badge-green' : 'badge-red'}`}>
                      {s.change_pct >= 0 ? '+' : '−'}{Math.abs(s.change_pct).toFixed(1)}%</span>}</td></tr>))}
              </tbody>
            </table>
            <p className="p-4 text-xs muted">Each figure averages offers from at least {p?.min_sellers_per_bucket ?? 3} sellers; change compares with the previous period of the same length.</p>
          </section>
        </div>
      </OrgGate>
    </div>
  );
}

export default function MarketPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Market /></Suspense>;
}
