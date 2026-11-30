'use client';
import { Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, apiBlob } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, humanize } from '@/lib/format';
import { can } from '@/lib/permissions';
import { useLoad } from '@/lib/use-load';
import { useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';

// Document centre (reference screen 14): the organization's KYC documents (org:manage, §13.3) with signed, audited downloads
// (§16.10), and the exports available to it. Deal and collection evidence stays on each DealPass / pickup.

interface Doc { id: string; doc_type: string; file_id: string; doc_number: string | null; expires_on: string | null; status: string;
  review_note: string | null; created_at: string; supersedes_id: string | null }
const STATUS: Record<string, string> = { uploaded: 'badge-blue', accepted: 'badge-green', rejected: 'badge-red', expired: 'badge-red', superseded: '' };
type Tab = 'all' | 'compliance' | 'exports';

function Documents() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const manage = can(org, 'org:manage');
  const [tab, setTab] = useState<Tab>('all');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const loader = useCallback(() => api<Doc[]>(`/orgs/${orgId}/documents`, { orgId }), [orgId]);
  const docs = useLoad(orgId && manage ? loader : null);
  const current = (docs.data ?? []).filter((d) => tab !== 'compliance' || d.status !== 'superseded');
  const editable = org && ['draft', 'info_requested', 'expired'].includes(org.verification_status);

  async function view(d: Doc) {
    setMsg({});
    try {
      const r = await api<{ url: string }>(`/files/${d.file_id}/download-url`, { orgId });
      window.open(r.url, '_blank', 'noopener');
    } catch (e) { setMsg({ error: errorMessage(e) }); }
  }
  async function exportCsv() {
    setMsg({});
    try {
      const url = URL.createObjectURL(await apiBlob(`/orgs/${orgId}/exports/uco-disposal.csv`, { orgId }));
      Object.assign(document.createElement('a'), { href: url, download: 'uco-disposal.csv' }).click();
      URL.revokeObjectURL(url);
      setMsg({ notice: 'UCO disposal register downloaded.' });
    } catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-[26px] font-bold">Document Centre</h1><p className="mt-1 text-[15px] muted">Manage and download your business documents</p></div>
        {manage && orgId && <Link className="btn h-10 px-5" href={editable ? `/onboarding?org=${orgId}` : `/org?org=${orgId}`}><Icon name="plus" size={18} />Upload Document</Link>}
      </div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to manage documents.">
        {!manage ? <p className="card muted">Only the organization owner manages business documents.</p> : (
          <section className="card card-flush">
            <div className="tabs border-b p-3" role="tablist" style={{ borderColor: 'var(--border)' }}>
              {([['all', 'All Documents'], ['compliance', 'Compliance (KYC)'], ['exports', 'Exports']] as [Tab, string][]).map(([t, l]) => (
                <button key={t} type="button" role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}</button>))}
            </div>
            <div className="p-0"><Alerts error={msg.error ?? docs.error} notice={msg.notice} /></div>
            {tab === 'exports' ? (
              <div className="p-5">
                {org?.org_type === 'generator' ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
                    <div><p className="font-semibold">UCO disposal register (CSV)</p><p className="text-sm muted">Every confirmed collection from your sites.</p></div>
                    <button type="button" className="btn btn-secondary" onClick={() => void exportCsv()}><Icon name="upload" size={16} style={{ transform: 'rotate(180deg)' }} />Download</button>
                  </div>) : <EmptyState icon="file" title="No exports for this organization type">DealPass statements are planned with the reports milestone (M7).</EmptyState>}
              </div>
            ) : (
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Document</th><th>Type</th><th>Number</th><th>Uploaded on</th><th>Expires</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>
                  {docs.loading && !docs.data && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
                  {docs.data && current.length === 0 && <tr><td colSpan={7} className="muted">No documents yet.</td></tr>}
                  {current.map((d) => (
                    <tr key={d.id}>
                      <td><span className="flex items-center gap-2 font-semibold"><Icon name="file" size={17} style={{ color: 'var(--brand)' }} />{humanize(d.doc_type)}</span>
                        {d.review_note && <span className="block text-xs muted">COSMY Group: {d.review_note}</span>}</td>
                      <td>Compliance</td><td>{d.doc_number ?? '—'}</td><td>{formatDate(d.created_at)}</td><td>{formatDate(d.expires_on) || '—'}</td>
                      <td><span className={`badge ${STATUS[d.status] ?? ''}`}>{d.status}</span></td>
                      <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => void view(d)}>View <Icon name="external" size={14} /></button></td>
                    </tr>))}
                </tbody>
              </table></div>)}
          </section>)}
        <p className="mt-4 text-sm muted">Dispatch, receipt and quality evidence is kept on each DealPass; collection photos on each pickup. Each download link is signed and recorded.</p>
      </OrgGate>
    </div>
  );
}

export default function DocumentsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Documents /></Suspense>;
}
