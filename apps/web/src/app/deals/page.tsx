'use client';
import { Suspense, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { ACTIVE_ORDER, tonnes } from '@/lib/dashboard';
import { formatDate } from '@/lib/format';
import { DEAL_STATUS, label } from '@/lib/labels';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { Alerts, OrgGate } from '@/components/ui';

// §13.8 DealPass list for one of the caller's organisations (buyer or seller side). Counterparty identity is not shown here (B20).
// Views (sidebar): "Bids & Offers" = negotiating proposals; "Orders" = accepted until completion; "All".

interface DealRow { id: string; deal_code: string; status: string; quality_status: string; settlement_status: string; my_side: 'buyer' | 'seller';
  final_qty_kg: string | null; dispute_hold: boolean; amendment_pending: boolean; created_at: string }

const VIEWS = { negotiating: 'Bids & Offers', orders: 'Orders', all: 'All DealPasses' } as const;
type View = keyof typeof VIEWS;
const BADGE: Record<string, string> = { negotiating: 'badge-blue', accepted: 'badge-green', dispatched: 'badge-amber', received: 'badge-amber',
  quantity_final: 'badge-green', completed: 'badge-green', rejected: 'badge-red', cancelled: 'badge-red', voided: 'badge-red' };

function inView(d: DealRow, v: View): boolean {
  if (v === 'negotiating') return d.status === 'negotiating';
  if (v === 'orders') return (ACTIVE_ORDER as readonly string[]).includes(d.status) || d.status === 'completed';
  return true;
}

function DealsList() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = (params.get('view') && params.get('view')! in VIEWS ? params.get('view') : 'all') as View;
  const { session, org, loading } = useOrgSelection('deals');
  const orgId = org?.org_id;
  const loader = useCallback(() => api<DealRow[]>('/deals', { orgId }), [orgId]);
  const rows = useLoad(orgId ? loader : null);
  const list = (rows.data ?? []).filter((d) => inView(d, view)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const setView = (v: View) => {
    const p = new URLSearchParams(params.toString());
    if (v === 'all') p.delete('view'); else p.set('view', v);
    router.replace(`${pathname}?${p}`, { scroll: false });
  };

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-[26px] font-bold">{VIEWS[view]}</h1>
          <p className="mt-1 text-[15px] muted">{view === 'negotiating' ? 'DealPass proposals being negotiated. Both owners accept the same version and hash.'
            : view === 'orders' ? 'Accepted DealPasses from dispatch to completion.' : 'Every DealPass of this organization.'}</p></div>
        <Link className="btn h-10 px-5" href={orgHref('/marketplace', orgId)}><Icon name="marketplace" size={18} />Marketplace</Link>
      </div>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="None of your organizations takes part in deals. Deals are for verified buyers and aggregators, through their owner or staff.">
        <Alerts error={rows.error} />
        <section className="card card-flush">
          <div className="tabs p-4" role="tablist">
            {(Object.keys(VIEWS) as View[]).map((v) => (
              <button key={v} type="button" role="tab" className="tab" aria-selected={view === v} onClick={() => setView(v)}>
                {VIEWS[v]} <span className="ml-1 opacity-70">{(rows.data ?? []).filter((d) => inView(d, v)).length}</span></button>))}
          </div>
          <div className="overflow-x-auto"><table className="table">
            <thead><tr><th>DealPass</th><th>Your side</th><th>Final quantity</th><th>Status</th><th>Created</th><th /></tr></thead>
            <tbody>
              {rows.loading && !rows.data && <tr><td colSpan={6} className="muted">Loading…</td></tr>}
              {rows.data && list.length === 0 && <tr><td colSpan={6} className="muted">Nothing here yet. Propose a deal from the marketplace.</td></tr>}
              {list.map((d) => (
                <tr key={d.id}>
                  <td className="font-semibold">{d.deal_code}</td><td className="capitalize">{d.my_side}</td>
                  <td>{d.final_qty_kg ? `${tonnes([d.final_qty_kg])} tonnes` : '—'}</td>
                  <td className="space-x-1"><span className={`badge ${BADGE[d.status] ?? ''}`}>{label(DEAL_STATUS, d.status)}</span>
                    {d.dispute_hold && <span className="badge badge-red">On hold (dispute)</span>}
                    {d.amendment_pending && <span className="badge badge-amber">Amendment pending</span>}</td>
                  <td>{formatDate(d.created_at)}</td>
                  <td><Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${d.id}`, orgId)}>Open</Link></td>
                </tr>))}
            </tbody>
          </table></div>
        </section>
      </OrgGate>
    </div>
  );
}

export default function DealsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DealsList /></Suspense>;
}
