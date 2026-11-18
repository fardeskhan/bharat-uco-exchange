'use client';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';

// §13.8 DealPass list for one of the caller's organisations (buyer or seller side). Counterparty identity is not shown here (B20).

interface MeOrg { org_id: string; org_type: string; legal_name: string; verification_status: string; role: string }
interface DealRow { id: string; deal_code: string; status: string; quality_status: string; settlement_status: string; my_side: 'buyer' | 'seller';
  final_qty_kg: string | null; dispute_hold: boolean; amendment_pending: boolean; created_at: string }

const STATUS: Record<string, string> = { negotiating: 'Negotiating', accepted: 'Accepted', dispatched: 'Dispatched', received: 'Received',
  quantity_final: 'Quantity final', completed: 'Completed', rejected: 'Rejected', expired: 'Expired', withdrawn: 'Withdrawn',
  cancelled: 'Cancelled', voided: 'Voided' };

function DealsList() {
  const router = useRouter();
  const params = useSearchParams();
  const [orgs, setOrgs] = useState<MeOrg[]>([]);
  const [orgId, setOrgId] = useState<string | null>(params.get('org'));
  const [rows, setRows] = useState<DealRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ organizations: MeOrg[] }>('/me');
        const eligible = me.organizations.filter((o) => o.org_type !== 'generator' && o.verification_status === 'verified' && o.role !== 'collection_agent');
        setOrgs(eligible);
        setOrgId((cur) => cur ?? eligible[0]?.org_id ?? null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
        else setError(e instanceof ApiError ? e.message : 'Something went wrong.');
      }
    })();
  }, [router]);

  useEffect(() => {
    if (!orgId) return;
    api<DealRow[]>('/deals', { orgId }).then(setRows).catch((e) => setError(e instanceof ApiError ? e.message : 'Something went wrong.'));
  }, [orgId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">DealPasses</h1>
        <div className="flex items-center gap-2">
          {orgs.length > 1 && <select className="input" aria-label="Organization" value={orgId ?? ''} onChange={(e) => setOrgId(e.target.value)}>
            {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.legal_name}</option>)}</select>}
          <Link className="btn" href="/marketplace">Marketplace</Link>
          <Link className="btn" href="/dashboard">Dashboard</Link>
        </div>
      </div>
      {error && <p className="card error" role="alert">{error}</p>}
      <section className="card">
        {rows.length === 0 && !error && <p className="muted">No deals yet. Propose one from the marketplace.</p>}
        <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
          {rows.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
              <span><strong>{d.deal_code}</strong> <span className="muted">· you are the {d.my_side}{d.final_qty_kg ? ` · ${d.final_qty_kg} kg final` : ''}</span></span>
              <span className="flex flex-wrap items-center gap-2">
                <span className="chip">Deal: {STATUS[d.status] ?? d.status}</span>
                {d.dispute_hold && <span className="chip">On hold (dispute)</span>}
                {d.amendment_pending && <span className="chip">Amendment pending</span>}
                <Link className="underline" href={`/deals/${d.id}?org=${orgId}`}>Open</Link>
              </span>
            </li>))}
        </ul>
      </section>
    </div>
  );
}

export default function DealsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DealsList /></Suspense>;
}
