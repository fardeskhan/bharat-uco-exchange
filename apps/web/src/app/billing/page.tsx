'use client';
import { Suspense, useCallback } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { formatRupees, humanize } from '@/lib/format';
import { COMMISSION_STATUS, label } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { EmptyState, KpiCard } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';

// Commission & billing (reference screen 15 "Membership & Billing"). COSMY's revenue in v3.2 is commission on deals (B2/B3),
// so this page shows the organization's commission obligations (§13.11, commission:read). There is no membership plan
// (design gap G-02); invoices and payments arrive with M5. Settlement of the oil itself happens between the parties.

interface Obligation { id: string; deal_id: string; deal_code: string | null; side: string; status: string; treatment: string; accrued_paise: string;
  balance_paise: string; dispute_hold: boolean; provisional: boolean; rule: { rate_bps: number; test_only?: boolean } }
const sum = (xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);

function Billing() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const allowed = can(org, 'commission:read');
  const loader = useCallback(() => api<Obligation[]>('/commission/obligations', { orgId }), [orgId]);
  const rows = useLoad(orgId && allowed ? loader : null);
  const list = rows.data ?? [];
  return (
    <div>
      <div className="mb-6"><h1 className="text-[26px] font-bold">Commission &amp; Billing</h1><p className="mt-1 text-[15px] muted">COSMY Group commission on your DealPasses</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to see billing.">
        {!allowed ? <p className="card muted">Commission is visible to the owner and finance staff.</p> : (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <KpiCard icon="rupee" tone="green" label="Accrued commission" loading={rows.loading && !rows.data} value={formatRupees(sum(list.map((o) => o.accrued_paise)))} sub="your side, excl. GST" />
              <KpiCard icon="orders" tone="blue" label="Outstanding balance" loading={rows.loading && !rows.data} value={formatRupees(sum(list.map((o) => o.balance_paise)))} sub="invoicing starts with M5" />
              <KpiCard icon="shield" tone="amber" label="On dispute hold" loading={rows.loading && !rows.data} value={list.filter((o) => o.dispute_hold).length} />
            </div>
            <Alerts error={rows.error} />
            <section className="card card-flush">
              <h2 className="panel-title p-5 pb-3">Commission obligations</h2>
              {rows.data && list.length === 0 ? <EmptyState icon="rupee" title="No commission yet">An obligation is created when a DealPass is accepted and accrues on the final quantity.</EmptyState> : (
                <div className="overflow-x-auto"><table className="table">
                  <thead><tr><th>DealPass</th><th>Side</th><th>Rate</th><th>Accrued</th><th>Balance</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {rows.loading && !rows.data && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
                    {list.map((o) => (
                      <tr key={o.id}>
                        <td className="font-semibold">{o.deal_code ?? '—'}{o.treatment === 'internal' && <span className="badge ml-2">{humanize(o.treatment)}</span>}</td>
                        <td className="capitalize">{o.side}</td>
                        <td>{(o.rule.rate_bps / 100).toFixed(2)}%{o.rule.test_only && <span className="badge badge-amber ml-1">test rule</span>}</td>
                        <td>{formatRupees(o.accrued_paise)}{o.provisional && <span className="badge badge-amber ml-1">provisional</span>}</td>
                        <td>{formatRupees(o.balance_paise)}</td>
                        <td><span className="badge">{label(COMMISSION_STATUS, o.status)}</span>{o.dispute_hold && <span className="badge badge-red ml-1">hold</span>}</td>
                        <td>{can(org, 'deal:propose') && <Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${o.deal_id}`, orgId)}>Open</Link>}</td>
                      </tr>))}
                  </tbody>
                </table></div>)}
            </section>
            <p className="text-sm muted">COSMY Group does not charge a membership fee in the pilot. Payments for oil are made directly between buyer and seller and never pass through COSMY Group.</p>
          </div>)}
      </OrgGate>
    </div>
  );
}

export default function BillingPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Billing /></Suspense>;
}
