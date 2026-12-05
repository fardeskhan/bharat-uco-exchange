'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { formatDate, roleLabel, sentenceCase } from '@/lib/format';
import { can } from '@/lib/permissions';
import { DOCUMENT_ACCEPT, filesIn, requireFiles, uploadFile } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState } from '@/components/kit';
import { Alerts, OrgGate, OrgPicker, SectionError } from '@/components/ui';
import { Badge, StatusBadge, useConfirm, useToast } from '@/components/ds';
import { ArchiveSiteDialog, EditSiteDialog, Site } from '@/components/site-dialogs';

// Organization workspace (v3.2 §4.1, §11.2, §11.3, §13.3, §13.5) in the COSMY design: overview, verification documents,
// agreement and submission, sites (generators), team members and invitations, and the aggregator application. Management
// sections show only with org:manage (SPEC-50); the API refuses them to everyone else regardless.

interface Org { id: string; org_type: string; legal_name: string; trade_name: string | null; gstin: string | null; gstin_exempt: boolean; pan_masked: string | null;
  address_line1: string | null; city: string | null; district: string | null; state: string | null; pincode: string | null; status: string;
  verification_status: string; created_at: string; my_role?: string }
interface ChecklistItem { code: string; label: string; doc_type: string | null; required: 'always' | 'if_gstin' | string; portal_check: boolean }
interface Checklist { version: number; counsel_confirmed: boolean; items: ChecklistItem[];
  agreement: { current_version: string; accepted_version: string | null; accepted_current: boolean } }
interface Doc { id: string; doc_type: string; status: string; review_note: string | null; created_at: string }
interface Member { id: string; user_id: string | null; role: string; status: string; name: string | null; email: string; joined_at: string | null; invite_expires_at: string | null }
interface App { id: string; status: string; service_pincodes: string[]; storage_summary: string; review_note: string | null; reason_code: string | null;
  submitted_at: string | null; reapply_after: string | null }

type Tab = 'overview' | 'verification' | 'sites' | 'team' | 'application';

function OrgWorkspace() {
  const { session, orgs, org: membership, select, loading } = useOrgSelection('org');
  const orgId = membership?.org_id;
  const manage = can(membership, 'org:manage');
  const isGenerator = membership?.org_type === 'generator';
  const isAggregator = membership?.org_type === 'aggregator';
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState<Site | null>(null);
  const [archiving, setArchiving] = useState<Site | null>(null);
  const toast = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const o = { orgId };

  const orgL = useCallback(() => api<Org>(`/orgs/${orgId}`, { orgId }), [orgId]);
  const checklistL = useCallback(() => api<Checklist>(`/orgs/${orgId}/verification-checklist`, { orgId }), [orgId]);
  const docsL = useCallback(() => api<Doc[]>(`/orgs/${orgId}/documents`, { orgId }), [orgId]);
  const sitesL = useCallback(() => api<Site[]>(`/orgs/${orgId}/sites`, { orgId }), [orgId]);
  const membersL = useCallback(() => api<Member[]>(`/orgs/${orgId}/members`, { orgId }), [orgId]);
  const appsL = useCallback(() => api<App[]>('/aggregator-applications', { orgId }), [orgId]);
  const org = useLoad(orgId ? orgL : null);
  const checklist = useLoad(orgId ? checklistL : null);
  const docs = useLoad(orgId && manage ? docsL : null);
  const sites = useLoad(orgId && isGenerator ? sitesL : null);
  const members = useLoad(orgId && manage ? membersL : null);
  const apps = useLoad(orgId && manage && isAggregator ? appsL : null);

  const reloadAll = useCallback(async () => {
    await Promise.all([org.reload(), checklist.reload(), docs.reload(), sites.reload(), members.reload(), apps.reload(), session.reload()]);
  }, [org, checklist, docs, sites, members, apps, session]);
  const { busy, error, notice, run } = useAction(reloadAll);
  const call = (path: string, method: string, body?: unknown, idempotencyKey?: string) =>
    api(path, { method, ...o, ...(body === undefined ? {} : json(body)), idempotencyKey });

  function uploadDoc(e: FormEvent<HTMLFormElement>, docType: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(`doc-${docType}`, async (k) => {
      const [file] = requireFiles(filesIn(form, 'file'), { accept: DOCUMENT_ACCEPT, what: 'PDF, JPEG, PNG or WebP file' });
      const fileId = await uploadFile(orgId!, 'kyc', file);
      await call(`/orgs/${orgId}/documents`, 'POST', { file_id: fileId, doc_type: docType,
        doc_number: String(f.get('doc_number') ?? '').trim() || undefined, expires_on: String(f.get('expires_on') ?? '') || undefined }, k);
    }, 'Document uploaded.').then((ok) => { if (ok) form.reset(); });
  }
  function addSite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body: Record<string, string> = {};
    for (const k of ['name', 'address', 'pincode', 'lat', 'lng', 'contact_name', 'contact_mobile']) { const v = String(f.get(k) ?? '').trim(); if (v) body[k] = v; }
    void run('site', () => call(`/orgs/${orgId}/sites`, 'POST', body), 'Site added.').then((ok) => { if (ok) form.reset(); });
  }
  function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run('invite', () => call(`/orgs/${orgId}/members`, 'POST', { email: String(f.get('email')).trim(), role: String(f.get('role')) }),
      'Invitation sent. The person signs in with that email and opens the link in the email.').then((ok) => { if (ok) form.reset(); });
  }
  async function application(e: FormEvent<HTMLFormElement>, existing?: App) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { service_pincodes: String(f.get('service_pincodes')).split(/[\s,]+/).filter(Boolean),
      storage_summary: String(f.get('storage_summary')).trim(), declaration_version: 'pilot-declaration-1' };
    if (!(await confirm({ title: 'Submit the application to COSMY Group?', confirmLabel: 'Submit application',
      description: 'By submitting you confirm the aggregator declaration.' }))) return;
    void run('application', async (k) => {
      const a = existing ?? await call('/aggregator-applications', 'POST', body, k) as App;
      if (existing) await call(`/aggregator-applications/${a.id}`, 'PATCH', body);
      await call(`/aggregator-applications/${a.id}/submit`, 'POST');
    }, 'Application submitted to COSMY Group.');
  }

  const d = org.data;
  const needed = checklist.data?.items.filter((i) => i.doc_type && (i.required === 'always' || (i.required === 'if_gstin' && d?.gstin))) ?? [];
  const latest = (t: string) => docs.data?.find((x) => x.doc_type === t);
  const canEdit = d ? ['draft', 'info_requested', 'expired'].includes(d.verification_status) : false;
  const openApp = apps.data?.find((a) => !['rejected', 'withdrawn'].includes(a.status));
  const TABS: [Tab, string, boolean][] = [['overview', 'Overview', true], ['verification', 'Verification', true], ['sites', 'Sites', isGenerator],
    ['team', `Team members${members.data ? ` (${members.data.filter((m) => m.status !== 'removed').length})` : ''}`, manage], ['application', 'Aggregator application', manage && isAggregator]];

  return (
    <div>
      {confirmDialog}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-bold">{d?.legal_name ?? membership?.legal_name ?? 'Organization'}
            {d && <StatusBadge domain="verification" status={d.verification_status} className="ml-3 align-middle" />}</h1>
          {membership && <p className="mt-1 text-[15px] capitalize muted">{membership.org_type} · your role: {roleLabel(membership.role)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OrgPicker orgs={orgs} org={membership} onSelect={select} />
          {manage && canEdit && orgId && <Link className="btn h-10" href={`/onboarding?org=${orgId}`}><Icon name="shield" size={17} />Continue verification</Link>}
        </div>
      </div>
      <OrgGate loading={loading} error={session.error} org={membership} empty="You are not a member of any organization yet. Register your business to start.">
        <div className="space-y-6">
          <Alerts error={error ?? org.error} notice={notice} />
          <nav className="tabs card p-2" role="tablist">
            {TABS.filter(([, , show]) => show).map(([t, l]) => <button key={t} type="button" role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}</button>)}
          </nav>

          {tab === 'overview' && d && (
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <section className="card">
                <h2 className="panel-title mb-4">Business details</h2>
                <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {[['Legal name', d.legal_name], ['Trade name', d.trade_name ?? '—'], ['Business type', d.org_type], ['GSTIN', d.gstin ?? (d.gstin_exempt ? 'Not registered (exemption recorded)' : '—')],
                    ['PAN', d.pan_masked ?? '—'], ['Address', [d.address_line1, d.city].filter(Boolean).join(', ') || '—'], ['District', d.district ?? '—'],
                    ['State', d.state ?? '—'], ['Pincode', d.pincode ?? '—'], ['Registered on', formatDate(d.created_at)]].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3 border-b py-2" style={{ borderColor: 'var(--border)' }}><dt className="muted">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>))}
                </dl>
                <p className="mt-3 text-xs muted">Legal details can change only through re-verification. COSMY Group verification confirms that COSMY Group checked your documents; it is not a government licence.</p>
              </section>
              <section className="card space-y-3">
                <h2 className="panel-title">Status</h2>
                <p className="flex items-center justify-between text-sm"><span className="muted">Verification</span><StatusBadge domain="verification" status={d.verification_status} /></p>
                <p className="flex items-center justify-between text-sm"><span className="muted">Account</span><Badge tone={d.status === 'active' ? 'success' : 'danger'}>{sentenceCase(d.status)}</Badge></p>
                {checklist.data && <p className="flex items-center justify-between text-sm"><span className="muted">Participant agreement</span>
                  <Badge tone={checklist.data.agreement.accepted_current ? 'success' : 'warning'}>{checklist.data.agreement.accepted_current ? `Accepted ${checklist.data.agreement.current_version}` : 'Not accepted'}</Badge></p>}
                {manage && <div className="flex flex-wrap gap-2 pt-2">
                  <button className="btn btn-secondary btn-sm" onClick={() => setTab('verification')}>Documents</button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setTab('team')}>Team members</button>
                </div>}
              </section>
            </div>)}

          {tab === 'verification' && (
            <section className="card space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="panel-title">KYC & Verification</h2>
                {d && <StatusBadge domain="verification" status={d.verification_status} />}</div>
              <SectionError what="the verification checklist" error={checklist.error} />
              {checklist.data && !checklist.data.counsel_confirmed && <p className="text-xs muted">Checklist v{checklist.data.version} is provisional (pending legal review). Pilot use only.</p>}
              {!manage ? <p className="text-sm muted">Only the owner manages verification.</p> : checklist.data && (<>
                <SectionError what="uploaded documents" error={docs.error} />
                <ul className="space-y-3">
                  {needed.map((i) => {
                    const doc = latest(i.doc_type!);
                    return (
                      <li key={i.code} className="flex flex-wrap items-center gap-4 rounded-xl border p-4" style={{ borderColor: doc && doc.status !== 'rejected' ? '#bfe3cb' : 'var(--border)' }}>
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="file" size={22} /></span>
                        <div className="min-w-[180px] flex-1"><p className="font-semibold">{i.label}</p>
                          {doc ? <StatusBadge domain="document" status={doc.status} /> : <span className="text-sm muted">not uploaded</span>}
                          {doc?.review_note && <p className="mt-1 text-sm">COSMY Group: {doc.review_note}</p>}</div>
                        {canEdit && (
                          <form onSubmit={(e) => uploadDoc(e, i.doc_type!)} className="flex flex-wrap items-center gap-2">
                            <input className="input max-w-[240px]" type="file" name="file" accept={DOCUMENT_ACCEPT} required aria-label={`${i.label} file`} />
                            <input className="input max-w-[160px]" name="doc_number" placeholder="Number (optional)" aria-label={`${i.label} number`} />
                            <button className="btn btn-secondary btn-sm" disabled={busy}><Icon name="upload" size={15} />{doc ? 'Replace' : 'Upload'}</button>
                          </form>)}
                      </li>);
                  })}
                </ul>
                <div className="flex flex-wrap items-center gap-3">
                  {checklist.data.agreement.accepted_current
                    ? <span className="text-sm">Participant agreement {checklist.data.agreement.current_version} accepted.</span>
                    : <button className="btn btn-secondary" disabled={busy} onClick={async () => {
                        const v = checklist.data!.agreement.current_version;
                        if (await confirm({ title: `Accept participant agreement ${v}?`, description: 'You accept it on behalf of this organization.', confirmLabel: 'Accept agreement' })) {
                          void run('agreement', () => call(`/orgs/${orgId}/agreement`, 'POST', { version: v }), 'Agreement accepted.');
                        }
                      }}>Accept participant agreement ({checklist.data.agreement.current_version})</button>}
                  {canEdit && <button className="btn" disabled={busy} onClick={async () => {
                    if (await confirm({ title: 'Submit for COSMY Group verification?', description: 'Legal details lock until COSMY Group responds.', confirmLabel: 'Submit for verification' })) void run('submit', () => call(`/orgs/${orgId}/submit-verification`, 'POST'), 'Submitted for COSMY Group review.');
                  }}>Submit for verification</button>}
                </div>
              </>)}
            </section>)}

          {tab === 'sites' && isGenerator && (
            <section className="card card-flush">
              <h2 className="panel-title p-5 pb-3">Pickup sites</h2>
              <SectionError what="sites" error={sites.error} />
              {sites.data?.length === 0 ? <EmptyState icon="mapPin" title="No sites yet">Add the kitchen or outlet where oil is collected.</EmptyState> : (
                <div className="overflow-x-auto"><table className="table">
                  <thead><tr><th>Site</th><th>Address</th><th>Pincode</th><th>Location</th><th>Contact</th>{manage && <th className="relative"><span className="sr-only">Actions</span></th>}</tr></thead>
                  <tbody>{(sites.data ?? []).map((s) => <tr key={s.id}><td className="font-semibold">{s.name}</td><td>{s.address}</td><td>{s.pincode}</td>
                    <td>{s.lat ? `${s.lat}, ${s.lng}` : '—'}</td><td>{s.contact_name ?? '—'}{s.contact_mobile ? ` · ${s.contact_mobile}` : ''}</td>
                    {manage && <td className="whitespace-nowrap text-right">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</button>{' '}
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => setArchiving(s)} aria-label={`Archive ${s.name}`}>Archive</button>
                    </td>}</tr>)}</tbody>
                </table></div>)}
              <EditSiteDialog site={editing} onClose={() => setEditing(null)} onSave={async (s, body) => {
                await call(`/orgs/${orgId}/sites/${s.id}`, 'PATCH', body);
                toast.success(`${body.name ?? s.name} updated.`);
                await sites.reload();
              }} />
              <ArchiveSiteDialog site={archiving} onClose={() => setArchiving(null)} onArchive={async (s) => {
                await call(`/orgs/${orgId}/sites/${s.id}`, 'DELETE');
                toast.success(`${s.name} archived.`);
                await sites.reload();
              }} />
              {manage && (
                <form onSubmit={addSite} className="grid gap-3 border-t p-5 sm:grid-cols-3" style={{ borderColor: 'var(--border)' }}>
                  <p className="font-semibold sm:col-span-3">Add a site</p>
                  <input className="input" name="name" required minLength={2} placeholder="Site name" aria-label="Site name" />
                  <input className="input sm:col-span-2" name="address" required minLength={5} placeholder="Address" aria-label="Site address" />
                  <input className="input" name="pincode" required pattern="[1-9][0-9]{5}" placeholder="Pincode" aria-label="Site pincode" />
                  <input className="input" name="lat" pattern="-?\d{1,3}\.\d{1,6}" placeholder="Latitude (optional)" aria-label="Latitude" />
                  <input className="input" name="lng" pattern="-?\d{1,3}\.\d{1,6}" placeholder="Longitude (optional)" aria-label="Longitude" />
                  <input className="input" name="contact_name" placeholder="Contact name" aria-label="Contact name" />
                  <input className="input" name="contact_mobile" pattern="\+91[6-9]\d{9}" placeholder="+91…" aria-label="Contact mobile" />
                  <button className="btn" disabled={busy}><Icon name="plus" size={16} />Add site</button>
                </form>)}
            </section>)}

          {tab === 'team' && manage && (
            <section className="card card-flush">
              <h2 className="panel-title p-5 pb-3">Team members</h2>
              <SectionError what="members" error={members.error} />
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Joined</th><th /></tr></thead>
                <tbody>{(members.data ?? []).filter((m) => m.status !== 'removed').map((m) => (
                  <tr key={m.id}>
                    <td className="font-semibold">{m.name ?? '—'}</td><td>{m.email}</td><td className="capitalize">{roleLabel(m.role)}</td>
                    <td><Badge tone={m.status === 'active' ? 'success' : 'warning'}>{sentenceCase(m.status)}</Badge></td>
                    <td>{m.joined_at ? formatDate(m.joined_at) : m.invite_expires_at ? `invite expires ${formatDate(m.invite_expires_at)}` : '—'}</td>
                    <td>{m.role !== 'org_owner' && <button className="btn btn-danger btn-sm" disabled={busy} onClick={async () => {
                      if (await confirm({ title: `Remove ${m.name ?? m.email}?`, description: 'They lose access to this organization and their sessions are signed out immediately.', confirmLabel: 'Remove member', tone: 'danger' })) {
                        void run(`remove-${m.id}`, () => call(`/orgs/${orgId}/members/${m.id}`, 'DELETE'), 'Member removed.');
                      }
                    }}>Remove</button>}</td>
                  </tr>))}</tbody>
              </table></div>
              <form onSubmit={invite} className="flex flex-wrap items-end gap-2 border-t p-5" style={{ borderColor: 'var(--border)' }}>
                <label className="text-xs font-semibold muted">Email<input className="input mt-1 min-w-[260px]" type="email" name="email" required placeholder="name@company.in" /></label>
                <label className="text-xs font-semibold muted">Role<select className="input mt-1" name="role">
                  <option value="org_staff">Staff</option><option value="org_finance_staff">Finance staff</option>
                  {isAggregator && <option value="collection_agent">Collection agent</option>}</select></label>
                <button className="btn" disabled={busy}><Icon name="plus" size={16} />Invite member</button>
              </form>
            </section>)}

          {tab === 'application' && manage && isAggregator && (
            <section className="card space-y-4">
              <h2 className="panel-title">Aggregator application</h2>
              <SectionError what="applications" error={apps.error} />
              {(apps.data ?? []).map((a) => (
                <div key={a.id} className="space-y-2 rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <p className="flex flex-wrap items-center gap-2"><StatusBadge domain="application" status={a.status} /> Pincodes {a.service_pincodes.join(', ')}</p>
                  {a.review_note && <p>COSMY Group: {a.review_note}</p>}
                  {a.reapply_after && <p>You may re-apply after {formatDate(a.reapply_after)}.</p>}
                  {a.status === 'info_requested' && (
                    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const note = String(new FormData(e.currentTarget).get('note')).trim();
                      void run(`respond-${a.id}`, () => call(`/aggregator-applications/${a.id}/respond`, 'POST', { note }), 'Response sent.'); }}>
                      <input className="input flex-1" name="note" required minLength={5} placeholder="Your response" aria-label="Response to COSMY Group" />
                      <button className="btn" disabled={busy}>Send</button>
                    </form>)}
                  {['draft', 'submitted', 'info_requested'].includes(a.status) &&
                    <button className="btn btn-danger btn-sm" disabled={busy} onClick={async () => {
                      if (await confirm({ title: 'Withdraw this application?', confirmLabel: 'Withdraw', tone: 'danger' })) void run(`withdraw-${a.id}`, () => call(`/aggregator-applications/${a.id}/withdraw`, 'POST'), 'Application withdrawn.');
                    }}>Withdraw</button>}
                </div>))}
              {apps.data && (!openApp || openApp.status === 'draft') && (
                d?.verification_status !== 'verified' ? <p className="text-sm muted">Your organization must be verified before you apply.</p> : (
                  <form onSubmit={(e) => application(e, openApp)} className="grid gap-3">
                    <label className="label" htmlFor="service_pincodes">Service pincodes</label>
                    <input className="input" id="service_pincodes" name="service_pincodes" required placeholder="Comma-separated" defaultValue={openApp?.service_pincodes.join(', ')} />
                    <label className="label" htmlFor="storage_summary">Storage</label>
                    <textarea className="input" id="storage_summary" name="storage_summary" required minLength={5} placeholder="Location, capacity, containers" defaultValue={openApp?.storage_summary} />
                    <p className="text-xs muted">By submitting you confirm the aggregator declaration (pilot draft). Release A applications use the founding-partner basis: COSMY Group must approve a founding-partner exception for your organization before you can submit.</p>
                    <button className="btn justify-self-start" disabled={busy}>Submit application</button>
                  </form>))}
            </section>)}
        </div>
      </OrgGate>
    </div>
  );
}

export default function OrgPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><OrgWorkspace /></Suspense>;
}
