'use client';
import { FormEvent, Suspense, useCallback } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { formatDate, roleLabel } from '@/lib/format';
import { APPLICATION_STATUS, label, VERIFICATION_STATUS } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { DOCUMENT_ACCEPT, filesIn, requireFiles, uploadFile } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, OrgPicker, PageHeader, SectionError } from '@/components/ui';

// Organization workspace (v3.2 §4.1, §11.2, §11.3, §13.3, §13.5): verification documents, agreement, submission and status;
// sites (generators); members and invitations; the aggregator application. Management sections show only with org:manage
// (SPEC-50); the API refuses them to everyone else regardless.

interface Org { id: string; org_type: string; legal_name: string; gstin: string | null; status: string; verification_status: string;
  my_role?: string; my_permissions?: string[] }
interface ChecklistItem { code: string; label: string; doc_type: string | null; required: 'always' | 'if_gstin' | string; portal_check: boolean }
interface Checklist { version: number; counsel_confirmed: boolean; items: ChecklistItem[];
  agreement: { current_version: string; accepted_version: string | null; accepted_current: boolean } }
interface Doc { id: string; doc_type: string; status: string; review_note: string | null; created_at: string }
interface Site { id: string; name: string; address: string; pincode: string; lat: string | null; lng: string | null; archived_at?: string | null }
interface Member { id: string; user_id: string | null; role: string; status: string; name: string | null; email: string }
interface App { id: string; status: string; service_pincodes: string[]; storage_summary: string; review_note: string | null; reason_code: string | null;
  submitted_at: string | null; reapply_after: string | null }

function OrgWorkspace() {
  const { session, orgs, org: membership, select, loading } = useOrgSelection('org');
  const orgId = membership?.org_id;
  const manage = can(membership, 'org:manage');
  const isGenerator = membership?.org_type === 'generator';
  const isAggregator = membership?.org_type === 'aggregator';
  const o = { orgId };

  const orgLoader = useCallback(() => api<Org>(`/orgs/${orgId}`, { orgId }), [orgId]);
  const checklistLoader = useCallback(() => api<Checklist>(`/orgs/${orgId}/verification-checklist`, { orgId }), [orgId]);
  const docsLoader = useCallback(() => api<Doc[]>(`/orgs/${orgId}/documents`, { orgId }), [orgId]);
  const sitesLoader = useCallback(() => api<Site[]>(`/orgs/${orgId}/sites`, { orgId }), [orgId]);
  const membersLoader = useCallback(() => api<Member[]>(`/orgs/${orgId}/members`, { orgId }), [orgId]);
  const appsLoader = useCallback(() => api<App[]>('/aggregator-applications', { orgId }), [orgId]);

  const org = useLoad(orgId ? orgLoader : null);
  const checklist = useLoad(orgId ? checklistLoader : null);
  const docs = useLoad(orgId && manage ? docsLoader : null);
  const sites = useLoad(orgId && isGenerator ? sitesLoader : null);
  const members = useLoad(orgId && manage ? membersLoader : null);
  const apps = useLoad(orgId && manage && isAggregator ? appsLoader : null);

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
    for (const k of ['name', 'address', 'pincode', 'lat', 'lng', 'contact_name', 'contact_mobile']) {
      const v = String(f.get(k) ?? '').trim(); if (v) body[k] = v;
    }
    void run('site', () => call(`/orgs/${orgId}/sites`, 'POST', body), 'Site added.').then((ok) => { if (ok) form.reset(); });
  }

  function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run('invite', () => call(`/orgs/${orgId}/members`, 'POST', { email: String(f.get('email')).trim(), role: String(f.get('role')) }),
      'Invitation sent. The person signs in with that email and opens the link in the email.').then((ok) => { if (ok) form.reset(); });
  }

  function application(e: FormEvent<HTMLFormElement>, existing?: App) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { service_pincodes: String(f.get('service_pincodes')).split(/[\s,]+/).filter(Boolean),
      storage_summary: String(f.get('storage_summary')).trim(), declaration_version: 'pilot-declaration-1' };
    if (!window.confirm('Submit the application to COSMY? You confirm the aggregator declaration.')) return;
    void run('application', async (k) => {
      const a = existing ?? await call('/aggregator-applications', 'POST', body, k) as App;
      if (existing) await call(`/aggregator-applications/${a.id}`, 'PATCH', body);
      await call(`/aggregator-applications/${a.id}/submit`, 'POST');
    }, 'Application submitted to COSMY.');
  }

  const detail = org.data;
  const needed = checklist.data?.items.filter((i) => i.doc_type && (i.required === 'always' || (i.required === 'if_gstin' && detail?.gstin))) ?? [];
  const latest = (t: string) => docs.data?.find((d) => d.doc_type === t);
  const canEdit = detail ? ['draft', 'info_requested', 'expired'].includes(detail.verification_status) : false;
  const openApp = apps.data?.find((a) => !['rejected', 'withdrawn'].includes(a.status));

  return (
    <div className="space-y-6">
      <PageHeader title={detail?.legal_name ?? membership?.legal_name ?? 'Organization'}>
        <OrgPicker orgs={orgs} org={membership} onSelect={select} />
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </PageHeader>
      <OrgGate loading={loading} error={session.error} org={membership} empty="You are not a member of any organization yet. Create one from the dashboard.">
        {membership && <p className="muted text-sm">{membership.org_type} · your role: {roleLabel(membership.role)} · status {membership.status}</p>}
        <Alerts error={error ?? org.error} notice={notice} />

        <section className="card space-y-3">
          <h2 className="font-semibold">Verification</h2>
          {detail && <p><span className="chip">{label(VERIFICATION_STATUS, detail.verification_status)}</span></p>}
          <SectionError what="the verification checklist" error={checklist.error} />
          {checklist.data && !checklist.data.counsel_confirmed &&
            <p className="muted text-xs">Checklist v{checklist.data.version} is provisional (pending legal review). Pilot use only.</p>}
          {!manage ? <p className="muted text-sm">Only the owner manages verification.</p> : checklist.data && (
            <>
              <SectionError what="uploaded documents" error={docs.error} />
              <ul className="space-y-3">
                {needed.map((i) => {
                  const d = latest(i.doc_type!);
                  return (
                    <li key={i.code} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
                      <span>{i.label}{d ? <span className="chip ml-2">{d.status}</span> : <span className="muted ml-2 text-sm">not uploaded</span>}
                        {d?.review_note && <span className="block text-sm">COSMY: {d.review_note}</span>}</span>
                      {canEdit && (
                        <form onSubmit={(e) => uploadDoc(e, i.doc_type!)} className="flex flex-wrap items-center gap-2">
                          <input className="input" type="file" name="file" accept={DOCUMENT_ACCEPT} required aria-label={`${i.label} file`} />
                          <input className="input" name="doc_number" placeholder="Number (optional)" aria-label={`${i.label} number`} />
                          <button className="btn" disabled={busy}>{d ? 'Replace' : 'Upload'}</button>
                        </form>)}
                    </li>);
                })}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                {checklist.data.agreement.accepted_current
                  ? <span className="text-sm">Participant agreement {checklist.data.agreement.current_version} accepted.</span>
                  : <button className="btn" disabled={busy} onClick={() => {
                      const v = checklist.data!.agreement.current_version;
                      if (window.confirm(`Accept participant agreement ${v} on behalf of this organization?`)) {
                        void run('agreement', () => call(`/orgs/${orgId}/agreement`, 'POST', { version: v }), 'Agreement accepted.');
                      }
                    }}>Accept participant agreement ({checklist.data.agreement.current_version})</button>}
                {canEdit && <button className="btn" disabled={busy} onClick={() => {
                  if (window.confirm('Submit this organization for COSMY verification? Legal details lock until COSMY responds.')) {
                    void run('submit', () => call(`/orgs/${orgId}/submit-verification`, 'POST'), 'Submitted for COSMY review.');
                  }
                }}>Submit for verification</button>}
              </div>
            </>)}
        </section>

        {isGenerator && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Sites</h2>
            <SectionError what="sites" error={sites.error} />
            {sites.data?.length === 0 ? <p className="muted text-sm">No sites yet. Add the kitchen or outlet where oil is collected.</p> : (
              <ul className="text-sm">{(sites.data ?? []).map((s) => <li key={s.id}>{s.name} · {s.address} · {s.pincode}{s.lat ? ` · ${s.lat}, ${s.lng}` : ''}</li>)}</ul>)}
            {manage && (
              <form onSubmit={addSite} className="grid gap-3 sm:grid-cols-3">
                <input className="input" name="name" required minLength={2} placeholder="Site name" aria-label="Site name" />
                <input className="input sm:col-span-2" name="address" required minLength={5} placeholder="Address" aria-label="Site address" />
                <input className="input" name="pincode" required pattern="[1-9][0-9]{5}" placeholder="Pincode" aria-label="Site pincode" />
                <input className="input" name="lat" pattern="-?\d{1,3}\.\d{1,6}" placeholder="Latitude (optional)" aria-label="Latitude" />
                <input className="input" name="lng" pattern="-?\d{1,3}\.\d{1,6}" placeholder="Longitude (optional)" aria-label="Longitude" />
                <input className="input" name="contact_name" placeholder="Contact name" aria-label="Contact name" />
                <input className="input" name="contact_mobile" pattern="\+91[6-9]\d{9}" placeholder="+91…" aria-label="Contact mobile" />
                <button className="btn" disabled={busy}>Add site</button>
              </form>)}
          </section>)}

        {manage && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Members</h2>
            <SectionError what="members" error={members.error} />
            <ul className="text-sm">{(members.data ?? []).map((m) => <li key={m.id}>{m.name ?? m.email} · {roleLabel(m.role)} · {m.status}</li>)}</ul>
            <form onSubmit={invite} className="flex flex-wrap gap-2">
              <input className="input" type="email" name="email" required placeholder="Email to invite" aria-label="Invite email" />
              <select className="input" name="role" aria-label="Invite role">
                <option value="org_staff">Staff</option><option value="org_finance_staff">Finance staff</option>
                {isAggregator && <option value="collection_agent">Collection agent</option>}
              </select>
              <button className="btn" disabled={busy}>Invite</button>
            </form>
          </section>)}

        {manage && isAggregator && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Aggregator application</h2>
            <SectionError what="applications" error={apps.error} />
            {(apps.data ?? []).map((a) => (
              <div key={a.id} className="text-sm">
                <p><span className="chip">{label(APPLICATION_STATUS, a.status)}</span> · pincodes {a.service_pincodes.join(', ')}</p>
                {a.review_note && <p>COSMY: {a.review_note}</p>}
                {a.reapply_after && <p>You may re-apply after {formatDate(a.reapply_after)}.</p>}
                {a.status === 'info_requested' && (
                  <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); const note = String(new FormData(e.currentTarget).get('note')).trim();
                    void run(`respond-${a.id}`, () => call(`/aggregator-applications/${a.id}/respond`, 'POST', { note }), 'Response sent.'); }}>
                    <input className="input" name="note" required minLength={5} placeholder="Your response" aria-label="Response to COSMY" />
                    <button className="btn" disabled={busy}>Send</button>
                  </form>)}
                {['draft', 'submitted', 'info_requested'].includes(a.status) &&
                  <button className="btn mt-2" disabled={busy} onClick={() => {
                    if (window.confirm('Withdraw this application?')) void run(`withdraw-${a.id}`, () => call(`/aggregator-applications/${a.id}/withdraw`, 'POST'), 'Application withdrawn.');
                  }}>Withdraw</button>}
              </div>))}
            {apps.data && (!openApp || openApp.status === 'draft') && (
              detail?.verification_status !== 'verified' ? <p className="muted text-sm">Your organization must be verified before you apply.</p> : (
                <form onSubmit={(e) => application(e, openApp)} className="grid gap-3">
                  <input className="input" name="service_pincodes" required placeholder="Service pincodes, comma-separated" aria-label="Service pincodes"
                    defaultValue={openApp?.service_pincodes.join(', ')} />
                  <textarea className="input" name="storage_summary" required minLength={5} placeholder="Storage: location, capacity, containers"
                    aria-label="Storage summary" defaultValue={openApp?.storage_summary} />
                  <p className="muted text-xs">By submitting you confirm the aggregator declaration (pilot draft). Release A applications use the founding-partner
                    basis: COSMY must approve a founding-partner exception for your organization before you can submit.</p>
                  <button className="btn" disabled={busy}>Submit application</button>
                </form>))}
          </section>)}
      </OrgGate>
    </div>
  );
}

export default function OrgPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><OrgWorkspace /></Suspense>;
}
