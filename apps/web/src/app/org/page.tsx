'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';
import { uploadFile } from '@/lib/files';

// Organization workspace (v3.2 §4.1, §11.2, §11.3, §13.3, §13.5): verification documents, agreement, submission and status;
// sites (generators); members and invitations; the aggregator application. Owner actions are refused by the API for others.

interface Org { id: string; org_type: string; legal_name: string; gstin: string | null; status: string; verification_status: string; my_role?: string }
interface ChecklistItem { code: string; label: string; doc_type: string | null; required: 'always' | 'if_gstin' | string; portal_check: boolean }
interface Checklist { version: number; counsel_confirmed: boolean; items: ChecklistItem[];
  agreement: { current_version: string; accepted_version: string | null; accepted_current: boolean } }
interface Doc { id: string; doc_type: string; status: string; review_note: string | null; created_at: string }
interface Site { id: string; name: string; address: string; pincode: string; lat: string | null; lng: string | null; archived_at?: string | null }
interface Member { id: string; user_id: string | null; role: string; status: string; name: string | null; email: string }
interface App { id: string; status: string; service_pincodes: string[]; storage_summary: string; review_note: string | null; reason_code: string | null;
  submitted_at: string | null; reapply_after: string | null }

const VSTATUS: Record<string, string> = { draft: 'Draft — not yet submitted', pending_review: 'Submitted — COSMY is reviewing',
  info_requested: 'COSMY asked for more information', verified: 'Verified by COSMY', rejected: 'Rejected', expired: 'Expired — a document lapsed',
  revoked: 'Verification revoked' };
const ASTATUS: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', under_review: 'Under review', info_requested: 'More information requested',
  approval_pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };

function msg(e: unknown): string {
  if (e instanceof ApiError) {
    return `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}`;
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export default function OrgWorkspace() {
  const router = useRouter();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [org, setOrg] = useState<Org | null>(null);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [apps, setApps] = useState<App[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setOrgId(new URLSearchParams(window.location.search).get('org')); }, []);

  const load = useCallback(async () => {
    if (!orgId) return;
    const o = { orgId };
    try {
      const org = await api<Org>(`/orgs/${orgId}`, o);
      setOrg(org);
      const owner = org.my_role === 'org_owner';
      const [c, d, s, m, a] = await Promise.all([
        api<Checklist>(`/orgs/${orgId}/verification-checklist`, o),
        owner ? api<Doc[]>(`/orgs/${orgId}/documents`, o) : Promise.resolve([]),
        org.org_type === 'generator' ? api<Site[]>(`/orgs/${orgId}/sites`, o) : Promise.resolve([]),
        owner ? api<Member[]>(`/orgs/${orgId}/members`, o) : Promise.resolve([]),
        owner && org.org_type === 'aggregator' ? api<App[]>('/aggregator-applications', o) : Promise.resolve([]),
      ]);
      setChecklist(c); setDocs(d); setSites(s); setMembers(m); setApps(a);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
      else setError(msg(e));
    }
  }, [orgId, router]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); setNotice(done); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  const call = (path: string, method: string, body?: unknown, idempotent = false) =>
    api(path, { method, orgId: orgId!, body: body === undefined ? undefined : JSON.stringify(body), idempotent });

  function uploadDoc(e: FormEvent<HTMLFormElement>, docType: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const file = f.get('file') as File | null;
    if (!file || file.size === 0) { setError('Choose a PDF, JPEG, PNG or WebP file.'); return; }
    const form = e.currentTarget;
    void act(async () => {
      const fileId = await uploadFile(orgId!, 'kyc', file);
      await call(`/orgs/${orgId}/documents`, 'POST', { file_id: fileId, doc_type: docType,
        doc_number: String(f.get('doc_number') ?? '').trim() || undefined, expires_on: String(f.get('expires_on') ?? '') || undefined }, true);
      form.reset();
    }, 'Document uploaded.');
  }

  function addSite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, string> = {};
    for (const k of ['name', 'address', 'pincode', 'lat', 'lng', 'contact_name', 'contact_mobile']) {
      const v = String(f.get(k) ?? '').trim(); if (v) body[k] = v;
    }
    const form = e.currentTarget;
    void act(async () => { await call(`/orgs/${orgId}/sites`, 'POST', body); form.reset(); }, 'Site added.');
  }

  function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const form = e.currentTarget;
    void act(async () => { await call(`/orgs/${orgId}/members`, 'POST', { email: String(f.get('email')).trim(), role: String(f.get('role')) }); form.reset(); },
      'Invitation sent. The person signs in with that email and opens the link in the email.');
  }

  function application(e: FormEvent<HTMLFormElement>, existing?: App) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { service_pincodes: String(f.get('service_pincodes')).split(/[\s,]+/).filter(Boolean),
      storage_summary: String(f.get('storage_summary')).trim(), declaration_version: 'pilot-declaration-1' };
    void act(async () => {
      const a = existing ? existing : await call('/aggregator-applications', 'POST', body, true) as App;
      if (existing) await call(`/aggregator-applications/${a.id}`, 'PATCH', body);
      await call(`/aggregator-applications/${a.id}/submit`, 'POST');
    }, 'Application submitted to COSMY.');
  }

  if (!orgId) return <p className="muted">Open an organization from the dashboard.</p>;
  if (!org || !checklist) return <p className="muted">{error ?? 'Loading…'}</p>;
  const owner = org.my_role === 'org_owner';
  const needed = checklist.items.filter((i) => i.doc_type && (i.required === 'always' || (i.required === 'if_gstin' && org.gstin)));
  const latest = (t: string) => docs.find((d) => d.doc_type === t);
  const canEdit = ['draft', 'info_requested', 'expired'].includes(org.verification_status);
  const openApp = apps.find((a) => !['rejected', 'withdrawn'].includes(a.status));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{org.legal_name}</h1>
          <p className="muted text-sm">{org.org_type} · your role: {org.my_role?.replace('org_', '')} · status {org.status}</p>
        </div>
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </div>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}

      <section className="card space-y-3">
        <h2 className="font-semibold">Verification</h2>
        <p><span className="chip">{VSTATUS[org.verification_status] ?? org.verification_status}</span></p>
        {!checklist.counsel_confirmed && <p className="muted text-xs">Checklist v{checklist.version} is provisional (pending legal review). Pilot use only.</p>}
        {owner ? (
          <>
            <ul className="space-y-3">
              {needed.map((i) => {
                const d = latest(i.doc_type!);
                return (
                  <li key={i.code} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
                    <span>{i.label}{d ? <span className="chip ml-2">{d.status}</span> : <span className="muted ml-2 text-sm">not uploaded</span>}
                      {d?.review_note && <span className="block text-sm">COSMY: {d.review_note}</span>}</span>
                    {canEdit && (
                      <form onSubmit={(e) => uploadDoc(e, i.doc_type!)} className="flex flex-wrap items-center gap-2">
                        <input className="input" type="file" name="file" accept="application/pdf,image/jpeg,image/png,image/webp" required aria-label={`${i.label} file`} />
                        <input className="input" name="doc_number" placeholder="Number (optional)" aria-label={`${i.label} number`} />
                        <button className="btn" disabled={busy}>{d ? 'Replace' : 'Upload'}</button>
                      </form>)}
                  </li>);
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              {checklist.agreement.accepted_current
                ? <span className="text-sm">Participant agreement {checklist.agreement.current_version} accepted.</span>
                : <button className="btn" disabled={busy} onClick={() => act(() => call(`/orgs/${orgId}/agreement`, 'POST', { version: checklist.agreement.current_version }),
                  'Agreement accepted.')}>Accept participant agreement ({checklist.agreement.current_version})</button>}
              {canEdit && <button className="btn" disabled={busy}
                onClick={() => act(() => call(`/orgs/${orgId}/submit-verification`, 'POST'), 'Submitted for COSMY review.')}>Submit for verification</button>}
            </div>
          </>) : <p className="muted text-sm">Only the owner manages verification.</p>}
      </section>

      {org.org_type === 'generator' && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Sites</h2>
          {sites.length === 0 ? <p className="muted text-sm">No sites yet. Add the kitchen or outlet where oil is collected.</p> : (
            <ul className="text-sm">{sites.map((s) => <li key={s.id}>{s.name} · {s.address} · {s.pincode}{s.lat ? ` · ${s.lat}, ${s.lng}` : ''}</li>)}</ul>)}
          {owner && (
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

      {owner && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Members</h2>
          <ul className="text-sm">{members.map((m) => <li key={m.id}>{m.name ?? m.email} · {m.role.replace('org_', '').replace('_', ' ')} · {m.status}</li>)}</ul>
          <form onSubmit={invite} className="flex flex-wrap gap-2">
            <input className="input" type="email" name="email" required placeholder="Email to invite" aria-label="Invite email" />
            <select className="input" name="role" aria-label="Invite role">
              <option value="org_staff">Staff</option><option value="org_finance_staff">Finance staff</option>
              {org.org_type === 'aggregator' && <option value="collection_agent">Collection agent</option>}
            </select>
            <button className="btn" disabled={busy}>Invite</button>
          </form>
        </section>)}

      {owner && org.org_type === 'aggregator' && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Aggregator application</h2>
          {apps.map((a) => (
            <div key={a.id} className="text-sm">
              <p><span className="chip">{ASTATUS[a.status] ?? a.status}</span> · pincodes {a.service_pincodes.join(', ')}</p>
              {a.review_note && <p>COSMY: {a.review_note}</p>}
              {a.reapply_after && <p>You may re-apply after {new Date(a.reapply_after).toLocaleDateString('en-IN')}.</p>}
              {a.status === 'info_requested' && (
                <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); const note = String(new FormData(e.currentTarget).get('note'));
                  void act(() => call(`/aggregator-applications/${a.id}/respond`, 'POST', { note }), 'Response sent.'); }}>
                  <input className="input" name="note" required minLength={5} placeholder="Your response" aria-label="Response to COSMY" />
                  <button className="btn" disabled={busy}>Send</button>
                </form>)}
              {['draft', 'submitted', 'info_requested'].includes(a.status) &&
                <button className="btn mt-2" disabled={busy} onClick={() => act(() => call(`/aggregator-applications/${a.id}/withdraw`, 'POST'), 'Application withdrawn.')}>Withdraw</button>}
            </div>))}
          {(!openApp || openApp.status === 'draft') && (
            org.verification_status !== 'verified' ? <p className="muted text-sm">Your organization must be verified before you apply.</p> : (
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
    </div>
  );
}
