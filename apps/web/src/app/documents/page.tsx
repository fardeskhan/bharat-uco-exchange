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
import { DataTable, EmptyState, Page, StatusBadge, Tabs, useToast, type Column } from '@/components/ds';
import { OrgGate } from '@/components/ui';

// Document centre (reference screen 14): the organization's KYC documents (org:manage, §13.3) with signed, audited downloads
// (§16.10), and the exports available to it. Deal and collection evidence stays on each DealPass / pickup.

interface Doc { id: string; doc_type: string; file_id: string; doc_number: string | null; expires_on: string | null; status: string;
  review_note: string | null; created_at: string; supersedes_id: string | null }
type Tab = 'all' | 'compliance' | 'exports';

function Documents() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const manage = can(org, 'org:manage');
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('all');
  const loader = useCallback(() => api<Doc[]>(`/orgs/${orgId}/documents`, { orgId }), [orgId]);
  const docs = useLoad(orgId && manage ? loader : null);
  const current = docs.data?.filter((d) => tab !== 'compliance' || d.status !== 'superseded');
  const editable = org && ['draft', 'info_requested', 'expired'].includes(org.verification_status);

  async function view(d: Doc) {
    try {
      const r = await api<{ url: string }>(`/files/${d.file_id}/download-url`, { orgId });
      window.open(r.url, '_blank', 'noopener');
    } catch (e) { toast.error(errorMessage(e)); }
  }
  async function exportCsv() {
    try {
      const url = URL.createObjectURL(await apiBlob(`/orgs/${orgId}/exports/uco-disposal.csv`, { orgId }));
      Object.assign(document.createElement('a'), { href: url, download: 'uco-disposal.csv' }).click();
      URL.revokeObjectURL(url);
      toast.success('UCO disposal register downloaded.');
    } catch (e) { toast.error(errorMessage(e)); }
  }

  const columns: Column<Doc>[] = [
    { key: 'doc', header: 'Document', wrap: true, cell: (d) => <>
      <span className="flex items-center gap-2 font-semibold"><Icon name="file" size={17} style={{ color: 'var(--brand)' }} />{humanize(d.doc_type)}</span>
      {d.review_note && <span className="block text-xs muted">COSMY Group: {d.review_note}</span>}</> },
    { key: 'type', header: 'Type', cell: () => 'Compliance' },
    { key: 'number', header: 'Number', cell: (d) => d.doc_number ?? '—' },
    { key: 'uploaded', header: 'Uploaded on', cell: (d) => formatDate(d.created_at) },
    { key: 'expires', header: 'Expires', cell: (d) => formatDate(d.expires_on) || '—' },
    { key: 'status', header: 'Status', cell: (d) => <StatusBadge domain="document" status={d.status} /> },
    { key: 'view', header: '', srHeader: 'Action', cell: (d) => <button type="button" className="btn btn-secondary btn-sm" aria-label={`View ${humanize(d.doc_type)}`}
      onClick={() => void view(d)}>View <Icon name="external" size={14} /></button> },
  ];

  return (
    <Page title="Document Centre" description="Manage and download your business documents"
      actions={manage && orgId && <Link className="btn h-10 px-5" href={editable ? `/onboarding?org=${orgId}` : `/org?org=${orgId}`}><Icon name="plus" size={18} />Upload Document</Link>}>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to manage documents.">
        {!manage ? <p className="card muted">Only the organization owner manages business documents.</p> : (
          <section className="card card-flush">
            <Tabs label="Documents" value={tab} onChange={setTab} items={[
              { key: 'all', label: 'All Documents', count: docs.data?.length },
              { key: 'compliance', label: 'Compliance (KYC)' },
              { key: 'exports', label: 'Exports' }]}>
              {tab === 'exports' ? (
                <div className="p-5">
                  {org?.org_type === 'generator' ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
                      <div><p className="font-semibold">UCO disposal register (CSV)</p><p className="text-sm muted">Every confirmed collection from your sites.</p></div>
                      <button type="button" className="btn btn-secondary" onClick={() => void exportCsv()}><Icon name="upload" size={16} style={{ transform: 'rotate(180deg)' }} />Download</button>
                    </div>) : <EmptyState icon="file" title="No exports for this organization type">DealPass statements are planned with the reports milestone (M7).</EmptyState>}
                </div>
              ) : (
                <DataTable caption="Business documents" columns={columns} rows={current} rowKey={(d) => d.id} loading={docs.loading} error={docs.error}
                  empty={{ icon: 'file', title: 'No documents yet', body: 'Documents you upload during onboarding appear here with their review status.' }} />)}
            </Tabs>
          </section>)}
        <p className="mt-4 text-sm muted">Dispatch, receipt and quality evidence is kept on each DealPass; collection photos on each pickup. Each download link is signed and recorded.</p>
      </OrgGate>
    </Page>
  );
}

export default function DocumentsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Documents /></Suspense>;
}
