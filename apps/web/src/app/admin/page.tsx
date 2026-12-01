'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { KpiCard } from '@/components/kit';
import { FinanceConsole } from '@/components/finance-console';
import { DisputesConsole } from '@/components/disputes-console';
import { AuditConsole, ReportsConsole } from '@/components/reports-console';
import { AcademyConsole } from '@/components/academy-console';

// COSMY staff console (v3.2 §5.3, §13.12, §18): verification queue with checklist decisions and portal-check evidence,
// aggregator applications, the maker-checker inbox (approve needs password + authenticator code), the collection
// dispatch queue, lots (quarantine / release / close) and fraud flags. Every call is refused by the API unless the
// signed-in staff member has the role and a 2FA-verified session.

interface Me { id: string; name: string; platform_roles: string[]; mfa_enabled?: boolean; session_mfa_verified?: boolean }
interface OrgRow { id: string; org_type: string; legal_name: string; verification_status: string; status: string; gstin: string | null; state?: string | null }

/** Console KPI row (reference screen 16). Each count is requested on its own; a role that may not read a source shows "—". */
function ConsoleKpis() {
  const orgsL = useCallback(() => api<OrgRow[]>('/admin/orgs'), []);
  const pendingL = useCallback(() => api<OrgRow[]>('/admin/orgs?verification_status=pending_review'), []);
  const actionsL = useCallback(() => api<unknown[]>('/admin/actions'), []);
  const flagsL = useCallback(() => api<unknown[]>('/admin/fraud-flags?status=open'), []);
  const all = useLoad(orgsL), pending = useLoad(pendingL), actions = useLoad(actionsL), flags = useLoad(flagsL);
  const v = (x: { data?: unknown[]; error: string | null }) => (x.error ? '—' : x.data?.length ?? '…');
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard icon="building" tone="green" label="Total Businesses" value={v(all)} sub={all.error ? 'not visible to your role' : undefined} />
      <KpiCard icon="file" tone="amber" label="Pending KYC" value={v(pending)} sub={pending.error ? 'not visible to your role' : undefined} />
      <KpiCard icon="shield" tone="blue" label="Awaiting your approval" value={v(actions)} sub={actions.error ? 'not visible to your role' : undefined} />
      <KpiCard icon="info" tone="red" label="Open fraud flags" value={v(flags)} sub={flags.error ? 'not visible to your role' : undefined} />
    </div>
  );
}
interface Doc { id: string; doc_type: string; file_id: string; status: string; created_at: string }
interface Item { code: string; label: string; doc_type: string | null; required: string; portal_check: boolean }
interface Detail { org: OrgRow; documents: Doc[]; fraud_flags: { id: string; rule_code: string; status: string }[] }
interface Action { id: string; action_type: string; target_type: string; target_id: string | null; reason: string; status: string; maker_id: string;
  payload: unknown; awaiting_director: boolean }
interface App { id: string; org_id: string; status: string; service_pincodes: string[]; storage_summary: string; exception_type: string | null }
interface Lot { id: string; lot_code: string; org_id: string; status: string; qty_available: string; qty_reserved: string; quarantined_by_kind: string | null }
interface Col { id: string; status: string; preferred_date: string; aggregator_org_id: string | null; site?: { name: string; pincode: string } }
interface Flag { id: string; rule_code: string; severity: string; resource_type: string; status: string; created_at: string }

function msg(e: unknown): string {
  return e instanceof ApiError ? `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}` : e instanceof Error ? e.message : 'Something went wrong.';
}

export default function Admin() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [tab, setTab] = useState('verification');
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [inbox, setInbox] = useState<Action[]>([]);
  const [apps, setApps] = useState<App[]>([]);
  const [aggOrgs, setAggOrgs] = useState<OrgRow[]>([]);
  const [lots, setLots] = useState<Lot[]>([]);
  const [cols, setCols] = useState<Col[]>([]);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try { setMe(await api<Me>('/me')); } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login'); else setError(msg(e));
      }
    })();
  }, [router]);

  const load = useCallback(async () => {
    if (!me || me.platform_roles.length === 0) return;
    setError(null);
    // UAT-09: a refusal must be visible (an empty list would hide "your session needs 2FA" or "your role can't see this").
    const get = <T,>(p: string) => api<T>(p);
    try {
      if (tab === 'verification') setOrgs(await get<OrgRow[]>('/admin/orgs?verification_status=pending_review'));
      if (tab === 'inbox') setInbox(await get<Action[]>('/admin/actions'));
      if (tab === 'applications') {
        setApps(await get<App[]>('/admin/aggregator-applications'));
        setAggOrgs(await get<OrgRow[]>('/admin/orgs?org_type=aggregator&verification_status=verified'));
      }
      if (tab === 'lots') setLots(await get<Lot[]>('/admin/lots'));
      if (tab === 'collections') {
        setCols(await get<Col[]>('/admin/collections?status=requested'));
        setAggOrgs(await get<OrgRow[]>('/admin/orgs?org_type=aggregator&verification_status=verified'));
      }
      if (tab === 'flags') setFlags(await get<Flag[]>('/admin/fraud-flags?status=open'));
    } catch (e) { setError(msg(e)); }
  }, [me, tab]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); setNotice(done); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  const post = (p: string, body: unknown = {}) => api(p, { method: 'POST', body: JSON.stringify(body) });
  const ask = (label: string) => window.prompt(`${label} (at least 5 characters)`) ?? '';

  async function openOrg(o: OrgRow) {
    try {
      const d = await api<Detail>(`/admin/orgs/${o.id}`);
      const lists = await api<{ org_type: string; status: string; items: Item[] }[]>('/admin/settings/verification-checklists');
      setItems(lists.find((c) => c.org_type === o.org_type && c.status === 'active')?.items ?? []);
      setEvidence({});
      setDetail(d);
    } catch (e) { setError(msg(e)); }
  }

  async function viewDoc(fileId: string) {
    try {
      const r = await api<{ url: string }>(`/admin/files/${fileId}/view`, { method: 'POST', body: JSON.stringify({ reason_code: 'verification_review' }) });
      window.open(r.url, '_blank', 'noopener');
    } catch (e) { setError(msg(e)); }
  }

  async function uploadEvidence(code: string, file: File) {
    const u = await api<{ file_id: string; upload_url: string }>(`/admin/orgs/${detail!.org.id}/evidence/upload-url`, { method: 'POST',
      body: JSON.stringify({ mime: file.type, size_bytes: file.size }) });
    const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
    if (!put.ok) throw new Error('Upload failed');
    await api(`/admin/files/${u.file_id}/complete`, { method: 'POST' });
    setEvidence((e) => ({ ...e, [code]: u.file_id }));
  }

  function decide(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const decision = String(f.get('decision'));
    const checklist = items.map((i) => ({ code: i.code, result: String(f.get(`r_${i.code}`)) as 'pass' | 'fail' | 'na',
      ...(evidence[i.code] ? { evidence_file_id: evidence[i.code] } : {}) }));
    const body = { decision, ...(decision === 'verified' ? { checklist } : {}), note: String(f.get('note') ?? '').trim() || undefined,
      ...(decision === 'rejected' ? { reason_code: String(f.get('reason_code')) } : {}) };
    void act(async () => { await post(`/admin/orgs/${detail!.org.id}/verification`, body); setDetail(null); }, `Decision recorded: ${decision}.`);
  }

  function approve(e: FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const form = e.currentTarget;
    void act(async () => { await post(`/admin/actions/${id}/approve`, { password: String(f.get('password')), totp_code: String(f.get('totp_code')) }); form.reset(); },
      'Approved and executed.');
  }

  if (!me) return <p className="muted">{error ?? 'Loading…'}</p>;
  if (me.platform_roles.length === 0) return <p className="card">This console is for COSMY Group staff only.</p>;
  if (!me.session_mfa_verified) {
    return <p className="card error">COSMY Group staff must sign in with an authenticator code to use the console. Sign out and sign in again.</p>;
  }
  const TABS = [['verification', 'KYC & Verification'], ['applications', 'Aggregator applications'], ['inbox', 'Approvals'], ['collections', 'Dispatch queue'],
    ['lots', 'Lots'], ['flags', 'Fraud flags'],
    ...(me.platform_roles.some((r) => r === 'finance' || r === 'super_admin') ? [['finance', 'Finance']] : []),
    ...(me.platform_roles.some((r) => ['compliance', 'finance', 'super_admin'].includes(r)) ? [['disputes', 'Disputes'], ['reports', 'Reports']] : []),
    ...(me.platform_roles.some((r) => ['compliance', 'super_admin'].includes(r)) ? [['audit', 'Audit log']] : []),
    ...(me.platform_roles.some((r) => ['academy_admin', 'compliance', 'finance'].includes(r)) ? [['academy', 'Academy']] : [])];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-[26px] font-bold">Admin Console</h1><p className="mt-1 text-[15px] muted">Manage the UCO marketplace · {me.name} ({me.platform_roles.join(', ')})</p></div>
      </div>
      <ConsoleKpis />
      <nav className="tabs card p-2" role="tablist">{TABS.map(([k, v]) => (
        <button key={k} type="button" role="tab" className="tab" aria-selected={tab === k} onClick={() => { setTab(k); setDetail(null); }}>{v}</button>))}
      </nav>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}

      {tab === 'verification' && !detail && (
        <section className="card card-flush"><h2 className="panel-title p-5 pb-3">Recent KYC Requests</h2>
          {orgs.length === 0 ? <p className="px-5 pb-5 text-sm muted">Nothing waiting.</p> : (
            <div className="overflow-x-auto"><table className="table">
              <thead><tr><th>Business Name</th><th>Type</th><th>State</th><th>GSTIN</th><th>Action</th></tr></thead>
              <tbody>{orgs.map((o) => (
                <tr key={o.id}><td className="font-semibold">{o.legal_name}</td><td className="capitalize">{o.org_type}</td><td>{o.state ?? '—'}</td>
                  <td>{o.gstin ?? <span className="muted">exempt</span>}</td>
                  <td><button className="btn btn-sm" onClick={() => openOrg(o)}>Review</button></td></tr>))}</tbody>
            </table></div>)}
        </section>)}
      {tab === 'verification' && detail && (
        <section className="card space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-xl font-bold">{detail.org.legal_name}</h2><p className="text-sm capitalize muted">{detail.org.org_type} · KYC review</p></div>
            <button className="btn btn-secondary btn-sm" onClick={() => setDetail(null)}>Back to queue</button></div>
          {detail.fraud_flags.filter((f) => f.status === 'open').length > 0 &&
            <p className="error text-sm">Open fraud flags: {detail.fraud_flags.filter((f) => f.status === 'open').map((f) => f.rule_code).join(', ')}</p>}
          <h3 className="font-semibold">Documents</h3>
          <ul className="divide-y rounded-xl border text-sm" style={{ borderColor: 'var(--border)' }}>{detail.documents.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5"><span className="capitalize">{d.doc_type.replace(/_/g, ' ')} <span className="badge ml-2">{d.status}</span></span>
              <button className="btn btn-secondary btn-sm" onClick={() => viewDoc(d.file_id)}>View (logged)</button></li>))}</ul>
          <h3 className="font-semibold">Checklist decision</h3>
          <form onSubmit={decide} className="space-y-2">
            {items.map((i) => (
              <div key={i.code} className="flex flex-wrap items-center gap-3 border-b pb-2 text-sm" style={{ borderColor: 'var(--border)' }}>
                <span className="min-w-60 flex-1">{i.label}</span>
                <select className="input max-w-[140px]" name={`r_${i.code}`} aria-label={`${i.label} result`}
                  defaultValue={i.required === 'always' || (i.required === 'if_gstin' && detail.org.gstin) ? 'pass' : 'na'}>
                  <option value="pass">Pass</option><option value="fail">Fail</option><option value="na">N/A</option></select>
                {i.portal_check && (i.required === 'always' || (i.required === 'if_gstin' && detail.org.gstin)) && (evidence[i.code] ? <span>Portal evidence attached</span> :
                  <input className="input" type="file" accept="image/png,image/jpeg,application/pdf" aria-label={`${i.label} portal evidence`}
                    onChange={(e) => { const file = e.target.files?.[0]; if (file) void act(() => uploadEvidence(i.code, file), 'Evidence attached.'); }} />)}
              </div>))}
            <div className="flex flex-wrap gap-2">
              <select className="input" name="decision" aria-label="Decision"><option value="verified">Verify</option>
                <option value="info_requested">Request information</option><option value="rejected">Reject</option></select>
              <select className="input" name="reason_code" aria-label="Reject reason"><option value="documents_invalid">Documents invalid</option>
                <option value="identity_mismatch">Identity mismatch</option><option value="ineligible">Ineligible</option><option value="other">Other</option></select>
              <input className="input" name="note" placeholder="Note to the organization" aria-label="Note" />
              <button className="btn" disabled={busy}>Record decision</button>
            </div>
          </form>
        </section>)}

      {tab === 'applications' && (
        <section className="card space-y-2"><h2 className="font-semibold">Verified aggregators</h2>
          <p className="muted text-xs">Release A applications need an approved founding-partner exception (B13) before the aggregator can submit (UAT-13).</p>
          {aggOrgs.length === 0 && <p className="muted text-sm">None.</p>}
          {aggOrgs.map((o) => (
            <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{o.legal_name}</span>
              <button className="btn" disabled={busy} onClick={() => { const reason = ask('Founding exception reason'); if (reason) void act(() => post(`/admin/aggregators/${o.id}/exception`, { reason }), 'Founding exception proposed (needs a checker).'); }}>Propose founding exception</button>
            </div>))}
        </section>)}
      {tab === 'applications' && (
        <section className="card space-y-2"><h2 className="font-semibold">Aggregator applications</h2>
          {apps.length === 0 && <p className="muted text-sm">None.</p>}
          {apps.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>
              <span>{a.status} · pincodes {a.service_pincodes.join(', ')} · {a.exception_type ?? 'no exception yet'}</span>
              <span className="flex flex-wrap gap-2">
                {a.status === 'submitted' && <button className="btn" disabled={busy} onClick={() => act(() => post(`/admin/aggregator-applications/${a.id}/claim`), 'Claimed.')}>Claim</button>}
                {a.status === 'under_review' && <>
                  <button className="btn" disabled={busy} onClick={() => { const note = ask('What is missing?'); if (note) void act(() => post(`/admin/aggregator-applications/${a.id}/request-info`, { note }), 'Sent back for information.'); }}>Send back</button>
                  {!a.exception_type && <button className="btn" disabled={busy} onClick={() => { const reason = ask('Founding exception reason'); if (reason) void act(() => post(`/admin/aggregators/${a.org_id}/exception`, { reason }), 'Founding exception proposed (needs a checker).'); }}>Propose founding exception</button>}
                  <button className="btn" disabled={busy} onClick={() => { const reason = ask('Approval recommendation'); if (reason) void act(() => post(`/admin/aggregator-applications/${a.id}/recommend-approve`, { reason }), 'Approval proposed (needs a checker).'); }}>Recommend approval</button>
                  <button className="btn" disabled={busy} onClick={() => { const note = ask('Rejection note'); if (note) void act(() => post(`/admin/aggregator-applications/${a.id}/reject`, { reason_code: 'incomplete', note }), 'Rejected.'); }}>Reject</button>
                </>}
              </span>
            </div>))}
        </section>)}

      {tab === 'inbox' && (
        <section className="card space-y-3"><h2 className="font-semibold">Actions waiting for your decision</h2>
          {inbox.length === 0 && <p className="muted text-sm">Nothing for you to decide. (You never see actions you proposed or where you are conflicted.)</p>}
          {inbox.map((a) => (
            <div key={a.id} className="space-y-2 border-b pb-3 text-sm" style={{ borderColor: 'var(--border)' }}>
              <p><strong>{a.action_type}</strong> · {a.status}{a.awaiting_director ? ' · awaiting Director' : ''}</p>
              <p>Reason: {a.reason}</p>
              <pre className="muted overflow-x-auto text-xs">{JSON.stringify(a.payload)}</pre>
              <form onSubmit={(e) => approve(e, a.id)} className="flex flex-wrap gap-2">
                <input className="input" type="password" name="password" required autoComplete="current-password" placeholder="Your password" aria-label="Password" />
                <input className="input" name="totp_code" required pattern="\d{6}" inputMode="numeric" placeholder="Authenticator code" aria-label="Authenticator code" />
                <button className="btn" disabled={busy}>Approve</button>
                <button type="button" className="btn" disabled={busy} onClick={(e) => {
                  // SVC-09 (§13.12): a rejection needs the same password + authenticator code as an approval.
                  const f = e.currentTarget.form;
                  if (!f || !f.reportValidity()) return;
                  const reason = ask('Rejection reason');
                  if (!reason) return;
                  const field = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value;
                  void act(() => post(`/admin/actions/${a.id}/reject`, { reason, password: field('password'), totp_code: field('totp_code') }), 'Rejected.');
                }}>Reject</button>
              </form>
            </div>))}
        </section>)}

      {tab === 'collections' && (
        <section className="card space-y-2"><h2 className="font-semibold">Requests waiting for an aggregator</h2>
          {cols.filter((c) => !c.aggregator_org_id).length === 0 && <p className="muted text-sm">Dispatch queue is empty.</p>}
          {cols.filter((c) => !c.aggregator_org_id).map((c) => (
            <form key={c.id} className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget);
              void act(() => post(`/admin/collections/${c.id}/route`, { aggregator_org_id: String(f.get('agg')).trim(), reason: String(f.get('reason')).trim() }), 'Routed.'); }}>
              <span>{c.site?.name} ({c.site?.pincode}) · {c.preferred_date.slice(0, 10)}</span>
              <select className="input" name="agg" required aria-label="Aggregator">
                {aggOrgs.map((o) => <option key={o.id} value={o.id}>{o.legal_name}</option>)}</select>
              <input className="input" name="reason" required minLength={5} placeholder="Reason" aria-label="Routing reason" />
              <button className="btn" disabled={busy}>Route</button>
            </form>))}
        </section>)}

      {tab === 'lots' && (
        <section className="card"><h2 className="font-semibold">Lots</h2>
          <div className="-mx-5 overflow-x-auto px-5"><table className="w-full text-sm"><thead><tr className="text-left"><th>Lot</th><th>Available</th><th>Reserved</th><th>Status</th><th /></tr></thead>
            <tbody>{lots.map((l) => (
              <tr key={l.id}><td>{l.lot_code}</td><td>{l.qty_available}</td><td>{l.qty_reserved}</td><td>{l.status}{l.quarantined_by_kind ? ` (${l.quarantined_by_kind})` : ''}</td>
                <td className="space-x-2 whitespace-nowrap">
                  {l.status === 'active' && <button className="btn" disabled={busy} onClick={() => { const reason = ask('Quarantine reason'); if (reason) void act(() => post(`/admin/lots/${l.id}/quarantine`, { reason }), 'Quarantined.'); }}>Quarantine</button>}
                  {l.status === 'quarantined' && <button className="btn" disabled={busy} onClick={() => { const reason = ask('Release reason'); if (reason) void act(() => post(`/admin/lots/${l.id}/release`, { reason }), 'Released.'); }}>Release</button>}
                  {l.status === 'quarantined' && l.qty_available === '0.000' && l.qty_reserved === '0.000' &&
                    <button className="btn" disabled={busy} onClick={() => { const reason = ask('Close reason'); if (reason) void act(() => post(`/admin/lots/${l.id}/close`, { reason }), 'Closed.'); }}>Close</button>}
                </td></tr>))}</tbody></table></div>
        </section>)}

      {tab === 'finance' && <FinanceConsole userId={me.id} />}
      {tab === 'disputes' && <DisputesConsole roles={me.platform_roles} />}
      {tab === 'reports' && <ReportsConsole />}
      {tab === 'audit' && <AuditConsole />}
      {tab === 'academy' && <AcademyConsole roles={me.platform_roles} />}

      {tab === 'flags' && (
        <section className="card"><h2 className="font-semibold">Open fraud flags</h2>
          <p className="muted text-xs">Flags are information for reviewers; nothing is decided automatically.</p>
          <ul className="text-sm">{flags.map((f) => <li key={f.id}>{f.severity} · {f.rule_code} · {f.resource_type} · {new Date(f.created_at).toLocaleString('en-IN')}</li>)}</ul>
        </section>)}
    </div>
  );
}
