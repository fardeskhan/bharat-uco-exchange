'use client';
import { Suspense, useCallback } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { DEAL_STATUS, label } from '@/lib/labels';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, OrgPicker, PageHeader } from '@/components/ui';

// §13.8 DealPass list for one of the caller's organisations (buyer or seller side). Counterparty identity is not shown here (B20).

interface DealRow { id: string; deal_code: string; status: string; quality_status: string; settlement_status: string; my_side: 'buyer' | 'seller';
  final_qty_kg: string | null; dispute_hold: boolean; amendment_pending: boolean; created_at: string }

function DealsList() {
  const { session, orgs, org, select, loading } = useOrgSelection('deals');
  const orgId = org?.org_id;
  const loader = useCallback(() => api<DealRow[]>('/deals', { orgId }), [orgId]);
  const rows = useLoad(orgId ? loader : null);

  return (
    <div className="space-y-6">
      <PageHeader title="DealPasses">
        <OrgPicker orgs={orgs} org={org} onSelect={select} />
        <Link className="btn" href={orgHref('/marketplace', orgId)}>Marketplace</Link>
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </PageHeader>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="None of your organizations takes part in deals. Deals are for verified buyers and aggregators, through their owner or staff.">
        <Alerts error={rows.error} />
        <section className="card">
          {rows.loading && !rows.data && <p className="muted">Loading…</p>}
          {rows.data?.length === 0 && <p className="muted">No deals yet. Propose one from the marketplace.</p>}
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {(rows.data ?? []).map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <span><strong>{d.deal_code}</strong> <span className="muted">· you are the {d.my_side}{d.final_qty_kg ? ` · ${d.final_qty_kg} kg final` : ''}</span></span>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="chip">Deal: {label(DEAL_STATUS, d.status)}</span>
                  {d.dispute_hold && <span className="chip">On hold (dispute)</span>}
                  {d.amendment_pending && <span className="chip">Amendment pending</span>}
                  <Link className="underline" href={orgHref(`/deals/${d.id}`, orgId)}>Open</Link>
                </span>
              </li>))}
          </ul>
        </section>
      </OrgGate>
    </div>
  );
}

export default function DealsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DealsList /></Suspense>;
}
