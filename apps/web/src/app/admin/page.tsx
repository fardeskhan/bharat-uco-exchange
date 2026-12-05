'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';
import { formatDate, formatDateTime, sentenceCase } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { KpiCard } from '@/components/kit';
import dynamic from 'next/dynamic';
// Phase 9: each console is its own chunk, fetched when its tab opens (most staff use one or two), instead of all in the first load.
const consoleLoading = () => <p className="muted" role="status">Loading…</p>;
const FinanceConsole = dynamic(() => import('@/components/finance-console').then((m) => m.FinanceConsole), { loading: consoleLoading });
const DisputesConsole = dynamic(() => import('@/components/disputes-console').then((m) => m.DisputesConsole), { loading: consoleLoading });
const ReportsConsole = dynamic(() => import('@/components/reports-console').then((m) => m.ReportsConsole), { loading: consoleLoading });
const AuditConsole = dynamic(() => import('@/components/reports-console').then((m) => m.AuditConsole), { loading: consoleLoading });
const AcademyConsole = dynamic(() => import('@/components/academy-console').then((m) => m.AcademyConsole), { loading: consoleLoading });
import { Badge, useConfirm } from '@/components/ds';
import { actionLabel, payloadRows } from '@/lib/admin-labels';

// COSMY staff console (v3.2 §5.3, §13.12, §18): verification queue with checklist decisions and portal-check evidence,
// aggregator applications, the maker-checker inbox (approve needs password + authenticator code), the collection
// dispatch queue, lots (quarantine / release / close) with the mass-balance check, and fraud flags. Every call is refused
// by the API unless the signed-in staff member has the role and a 2FA-verified session; the buttons shown follow the
// staff member's permissions from GET /admin/me, and the API decides regardless.

interface Me { id: string; name: string; platform_roles: string[]; mfa_enabled?: boolean; session_mfa_verified?: boolean }
interface StaffMe { user_id: string; roles: string[]; permissions: string[] }
interface OrgRow { id: string; org_type: string; legal_name: string; verification_status: string; status: string; gstin: string | null; state?: string | null;
  is_cosmy_internal_unit?: boolean }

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
interface Violation { lot_id: string; org_id: string; field: string; lot_value: string; ledger_value: string }

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';
const VERIFICATION_TONE: Record<string, Tone> = { pending_review: 'warning', verified: 'success', info_requested: 'info', rejected: 'danger', unverified: 'neutral',
  revoked: 'danger' };
const APP_TONE: Record<string, Tone> = { draft: 'neutral', submitted: 'info', under_review: 'warning', info_requested: 'info', approved: 'success', rejected: 'danger' };
const LOT_TONE: Record<string, Tone> = { active: 'success', quarantined: 'warning', closed: 'neutral', depleted: 'neutral' };
const SEVERITY_TONE: Record<string, Tone> = { low: 'neutral', medium: 'warning', high: 'danger', critical: 'danger' };
const QUEUES = [['pending_review', 'Waiting for review'], ['info_requested', 'Information requested'], ['verified', 'Verified'], ['rejected', 'Rejected']] as const;
const DOC_STATUS_TONE: Record<string, Tone> = { uploaded: 'info', accepted: 'success', rejected: 'danger', superseded: 'neutral' };

function msg(e: unknown): string {
  return e instanceof ApiError ? `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}` : e instanceof Error ? e.message : 'Something went wrong.';
}

export default function Admin() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [staff, setStaff] = useState<StaffMe | null>(null);
  const [tab, setTab] = useState('verification');
  const [queue, setQueue] = useState<string>('pending_review');
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [inbox, setInbox] = useState<Action[]>([]);
  const [apps, setApps] = useState<App[]>([]);
  const [aggOrgs, setAggOrgs] = useState<OrgRow[]>([]);
  const [lots, setLots] = useState<Lot[]>([]);
  const [violations, setViolations] = useState<Violation[] | null>(null);
  const [cols, setCols] = useState<Col[]>([]);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { askReason, askForm, dialog } = useConfirm();

  useEffect(() => {
    (async () => {
      try {
        const m = await api<Me>('/me');
        setMe(m);
        // Gap 12: the staff roles and permissions come from the staff endpoint (it needs a 2FA-verified session).
        if (m.platform_roles.length > 0 && m.session_mfa_verified) {
          const s = await api<StaffMe>('/admin/me');
          if (!s.permissions.includes('ops:read')) setTab('inbox'); // the verification queue needs ops:read; Approvals is open to all staff
          setStaff(s);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login'); else setError(msg(e));
      }
    })();
  }, [router]);

  const can = (p: string) => Boolean(staff?.permissions.includes(p));

  const load = useCallback(async () => {
    if (!staff) return;
    setError(null);
    // UAT-09: a refusal must be visible (an empty list would hide "your session needs 2FA" or "your role can't see this").
    const get = <T,>(p: string) => api<T>(p);
    try {
      if (tab === 'verification') setOrgs(await get<OrgRow[]>(`/admin/orgs?verification_status=${queue}`));
      if (tab === 'inbox') setInbox(await get<Action[]>('/admin/actions'));
      if (tab === 'applications') {
        setApps(await get<App[]>('/admin/aggregator-applications'));
        setAggOrgs(await get<OrgRow[]>('/admin/orgs?org_type=aggregator&verification_status=verified'));
      }
      if (tab === 'lots') {
        setLots(await get<Lot[]>('/admin/lots'));
        setViolations((await get<{ violations: Violation[] }>('/admin/inventory/mass-balance')).violations);
      }
      if (tab === 'collections') {
        setCols(await get<Col[]>('/admin/collections?status=requested'));
        setAggOrgs(await get<OrgRow[]>('/admin/orgs?org_type=aggregator&verification_status=verified'));
      }
      if (tab === 'flags') setFlags(await get<Flag[]>('/admin/fraud-flags?status=open'));
    } catch (e) { setError(msg(e)); }
  }, [staff, tab, queue]);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); setNotice(done); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  }
  const post = (p: string, body: unknown = {}) => api(p, { method: 'POST', body: JSON.stringify(body) });
  const proposed = 'Proposed — it executes when a checker approves it in Approvals.';
  /** Asks for a reason (5–1000 characters) in a dialog, then runs the action with it. */
  async function withReason(title: string, label: string, confirmLabel: string, run: (reason: string) => Promise<unknown>, done: string, danger = false) {
    const reason = await askReason({ title, label, confirmLabel, tone: danger ? 'danger' : 'primary' });
    if (reason) void act(() => run(reason), done);
  }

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
    void act(async () => { await post(`/admin/orgs/${detail!.org.id}/verification`, body); setDetail(null); }, `Decision recorded: ${sentenceCase(decision).toLowerCase()}.`);
  }

  async function internalUnit(o: OrgRow) {
    const v = await askForm({ title: o.is_cosmy_internal_unit ? `Propose: ${o.legal_name} is no longer a COSMY internal unit` : `Propose: ${o.legal_name} is a COSMY internal unit`,
      description: 'Commission treatment changes only for obligations created after a checker approves it (§9.10, B1).', confirmLabel: 'Propose change', fields: [
        { name: 'corp', label: 'CORP-01 evidence reference', minLength: 3, maxLength: 200 },
        { name: 'reason', label: 'Reason', kind: 'textarea', minLength: 5, maxLength: 1000 }] });
    if (v) void act(() => post(`/admin/orgs/${o.id}/internal-unit`, { value: !o.is_cosmy_internal_unit, corp01_evidence_ref: v.corp, reason: v.reason }), proposed);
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
  if (!staff) return <p className="muted">{error ?? 'Loading…'}</p>;
  const roles = staff.roles;
  // Each tab appears only when the staff member holds the permission its list needs (from /admin/me, the live role grants), so no tab
  // opens onto a refusal. Finance and Academy check roles inside the API (financeReader, Academy roles), so they stay role-based.
  const TABS = ([
    ['verification', 'KYC & Verification', can('ops:read')], ['applications', 'Aggregator applications', can('aggregator:review')],
    ['inbox', 'Approvals', true], ['collections', 'Dispatch queue', can('ops:read')], ['lots', 'Lots', can('ops:read')],
    ['flags', 'Fraud flags', can('compliance:fraud')], ['finance', 'Finance', roles.some((r) => r === 'finance' || r === 'super_admin')],
    ['disputes', 'Disputes', can('dispute:resolve')], ['reports', 'Reports', can('reports:read')], ['audit', 'Audit log', can('audit:read')],
    ['academy', 'Academy', roles.some((r) => ['academy_admin', 'compliance', 'finance'].includes(r))],
  ] as [string, string, boolean][]).filter(([, , ok]) => ok);
  const openFlags = detail?.fraud_flags.filter((f) => f.status === 'open') ?? [];

  return (
    <div className="space-y-6">
      {dialog}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-[26px] font-bold">Admin Console</h1>
          <p className="mt-1 text-[15px] muted">Manage the UCO marketplace · {me.name} ({roles.map((r) => sentenceCase(r)).join(', ')})</p></div>
      </div>
      <ConsoleKpis />
      <nav className="tabs card p-2" role="tablist">{TABS.map(([k, v]) => (
        <button key={k} type="button" role="tab" className="tab" aria-selected={tab === k} onClick={() => { setTab(k); setDetail(null); setNotice(null); }}>{v}</button>))}
      </nav>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}

      {tab === 'verification' && !detail && (
        <section className="card card-flush">
          <div className="flex flex-wrap items-end justify-between gap-3 p-5 pb-3">
            <h2 className="panel-title">{QUEUES.find(([k]) => k === queue)?.[1] ?? 'Organizations'}</h2>
            <label className="text-sm">Show<select className="input mt-1" value={queue} onChange={(e) => setQueue(e.target.value)}>
              {QUEUES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          </div>
          {orgs.length === 0 ? <p className="px-5 pb-5 text-sm muted">{queue === 'pending_review' ? 'Nothing waiting.' : 'None.'}</p> : (
            <div className="ds-table-wrap"><table className="table">
              <thead><tr><th>Business name</th><th>Type</th><th>State</th><th>GSTIN</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{orgs.map((o) => (
                <tr key={o.id}><td className="font-semibold">{o.legal_name}{o.is_cosmy_internal_unit && <Badge tone="info" className="ml-2">COSMY internal unit</Badge>}</td>
                  <td>{sentenceCase(o.org_type)}</td><td>{o.state ?? '—'}</td>
                  <td>{o.gstin ?? <span className="muted">Exempt</span>}</td>
                  <td><Badge tone={VERIFICATION_TONE[o.verification_status] ?? 'neutral'}>{sentenceCase(o.verification_status)}</Badge></td>
                  <td><button className="btn btn-sm" onClick={() => openOrg(o)}>{o.verification_status === 'pending_review' ? 'Review' : 'Open'}</button></td></tr>))}</tbody>
            </table></div>)}
        </section>)}
      {tab === 'verification' && detail && (
        <section className="card space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-xl font-bold">{detail.org.legal_name}</h2>
              <p className="text-sm muted">{sentenceCase(detail.org.org_type)} · <Badge tone={VERIFICATION_TONE[detail.org.verification_status] ?? 'neutral'}>{sentenceCase(detail.org.verification_status)}</Badge>
                {detail.org.is_cosmy_internal_unit && <Badge tone="info" className="ml-1">COSMY internal unit</Badge>}</p></div>
            <div className="flex flex-wrap gap-2">
              {detail.org.verification_status === 'verified' && can('verify:org') && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason(
                `Propose revoking verification for ${detail.org.legal_name}?`, 'Why is verification revoked?', 'Propose revocation',
                (reason) => post(`/admin/orgs/${detail.org.id}/revoke-verification`, { reason }), proposed, true)}>Revoke verification…</button>}
              <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void internalUnit(detail.org)}>
                {detail.org.is_cosmy_internal_unit ? 'Remove internal-unit status…' : 'Mark as internal unit…'}</button>
              <button className="btn btn-secondary btn-sm" onClick={() => setDetail(null)}>Back to list</button>
            </div></div>
          {openFlags.length > 0 && <p className="error text-sm">Open fraud flags: {openFlags.map((f) => sentenceCase(f.rule_code)).join(', ')}</p>}
          <h3 className="font-semibold">Documents</h3>
          {detail.documents.length === 0 ? <p className="text-sm muted">No documents uploaded.</p> :
          <ul className="divide-y rounded-xl border text-sm" style={{ borderColor: 'var(--border)' }}>{detail.documents.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5"><span>{sentenceCase(d.doc_type)} <Badge tone={DOC_STATUS_TONE[d.status] ?? 'neutral'} className="ml-2">{sentenceCase(d.status)}</Badge></span>
              <button className="btn btn-secondary btn-sm" onClick={() => viewDoc(d.file_id)} aria-label={`View ${sentenceCase(d.doc_type)} (the view is logged)`}>View (logged)</button></li>))}</ul>}
          {detail.org.verification_status === 'pending_review' && can('verify:org') && <>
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
          </form></>}
        </section>)}

      {tab === 'applications' && (
        <section className="card space-y-2"><h2 className="font-semibold">Verified aggregators</h2>
          <p className="muted text-xs">Release A applications need an approved founding-partner exception (B13) before the aggregator can submit (UAT-13).</p>
          {aggOrgs.length === 0 && <p className="muted text-sm">None.</p>}
          {aggOrgs.map((o) => (
            <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{o.legal_name}</span>
              <button className="btn btn-sm" disabled={busy} onClick={() => void withReason(`Propose a founding exception for ${o.legal_name}?`, 'Founding exception reason',
                'Propose exception', (reason) => post(`/admin/aggregators/${o.id}/exception`, { reason }), proposed)}>Propose founding exception</button>
            </div>))}
        </section>)}
      {tab === 'applications' && (
        <section className="card card-flush"><h2 className="panel-title p-5 pb-3">Aggregator applications</h2>
          {apps.length === 0 ? <p className="px-5 pb-5 muted text-sm">None.</p> : (
          <div className="ds-table-wrap"><table className="table">
            <thead><tr><th>Status</th><th>Service pincodes</th><th>Exception</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{apps.map((a) => (
              <tr key={a.id}>
                <td><Badge tone={APP_TONE[a.status] ?? 'neutral'}>{sentenceCase(a.status)}</Badge></td>
                <td className="text-sm">{a.service_pincodes.join(', ')}</td>
                <td className="text-sm">{a.exception_type ? sentenceCase(a.exception_type) : <span className="muted">None yet</span>}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {a.status === 'submitted' && <button className="btn btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/aggregator-applications/${a.id}/claim`), 'Claimed.')}>Claim</button>}
                  {a.status === 'under_review' && <>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason('Send this application back?', 'What is missing?', 'Send back',
                      (note) => post(`/admin/aggregator-applications/${a.id}/request-info`, { note }), 'Sent back for information.')}>Send back</button>
                    {!a.exception_type && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason('Propose a founding exception?', 'Founding exception reason',
                      'Propose exception', (reason) => post(`/admin/aggregators/${a.org_id}/exception`, { reason }), proposed)}>Propose founding exception</button>}
                    <button className="btn btn-sm" disabled={busy} onClick={() => void withReason('Recommend approving this application?', 'Approval recommendation',
                      'Recommend approval', (reason) => post(`/admin/aggregator-applications/${a.id}/recommend-approve`, { reason }), proposed)}>Recommend approval</button>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason('Reject this application?', 'Rejection note', 'Reject application',
                      (note) => post(`/admin/aggregator-applications/${a.id}/reject`, { reason_code: 'incomplete', note }), 'Rejected.', true)}>Reject</button>
                  </>}
                </td>
              </tr>))}</tbody>
          </table></div>)}
        </section>)}

      {tab === 'inbox' && (
        <section className="card space-y-3"><h2 className="font-semibold">Actions waiting for your decision</h2>
          {inbox.length === 0 && <p className="muted text-sm">Nothing for you to decide. (You never see actions you proposed or where you are conflicted.)</p>}
          {inbox.map((a) => (
            <div key={a.id} className="space-y-2 border-b pb-3 text-sm" style={{ borderColor: 'var(--border)' }}>
              <p className="flex flex-wrap items-center gap-2"><strong>{actionLabel(a.action_type)}</strong>
                <Badge tone="warning">{sentenceCase(a.status)}</Badge>{a.awaiting_director && <Badge tone="info">Awaiting Director</Badge>}</p>
              <p>Reason: {a.reason}</p>
              {payloadRows(a.payload).length > 0 && <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-xs">
                {payloadRows(a.payload).map(([k, v]) => <div key={k} className="contents"><dt className="muted">{k}</dt><dd className="break-all">{v}</dd></div>)}</dl>}
              <form onSubmit={(e) => approve(e, a.id)} className="flex flex-wrap gap-2">
                <input className="input" type="password" name="password" required autoComplete="current-password" placeholder="Your password" aria-label="Password" />
                <input className="input" name="totp_code" required pattern="\d{6}" inputMode="numeric" autoComplete="one-time-code" placeholder="Authenticator code" aria-label="Authenticator code" />
                <button className="btn" disabled={busy}>Approve</button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={async (e) => {
                  // SVC-09 (§13.12): a rejection needs the same password + authenticator code as an approval. They are read before the dialog opens.
                  const f = e.currentTarget.form;
                  if (!f || !f.reportValidity()) return;
                  const field = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value;
                  const password = field('password'), totp = field('totp_code');
                  const reason = await askReason({ title: `Reject ${actionLabel(a.action_type).toLowerCase()}?`, label: 'Rejection reason', confirmLabel: 'Reject action', tone: 'danger' });
                  if (!reason) return;
                  void act(async () => { await post(`/admin/actions/${a.id}/reject`, { reason, password, totp_code: totp }); f.reset(); }, 'Rejected.');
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
              <span>{c.site?.name} ({c.site?.pincode}) · {formatDate(c.preferred_date)}</span>
              <select className="input" name="agg" required aria-label="Aggregator">
                {aggOrgs.map((o) => <option key={o.id} value={o.id}>{o.legal_name}</option>)}</select>
              <input className="input" name="reason" required minLength={5} placeholder="Reason" aria-label="Routing reason" />
              <button className="btn" disabled={busy}>Route</button>
            </form>))}
        </section>)}

      {tab === 'lots' && (
        <section className="card space-y-2" aria-label="Mass balance">
          <h2 className="font-semibold">Mass balance</h2>
          {violations === null ? <p className="text-sm muted">Checking…</p> : violations.length === 0
            ? <p className="text-sm"><Badge tone="success">Balanced</Badge> Every lot&apos;s quantities match its movement ledger.</p>
            : <>
              <p className="text-sm error">{violations.length} difference{violations.length === 1 ? '' : 's'} between lots and the movement ledger. The nightly job raises a fraud flag for each; nothing is corrected automatically.</p>
              <div className="ds-table-wrap"><table className="table">
                <thead><tr><th>Lot</th><th>Quantity</th><th>On the lot (kg)</th><th>From the ledger (kg)</th></tr></thead>
                <tbody>{violations.map((x) => (
                  <tr key={`${x.lot_id}-${x.field}`}><td>{lots.find((l) => l.id === x.lot_id)?.lot_code ?? `${x.lot_id.slice(0, 8)}…`}</td>
                    <td>{sentenceCase(x.field.replace(/^qty_/, ''))}</td><td>{x.lot_value}</td><td>{x.ledger_value}</td></tr>))}</tbody>
              </table></div></>}
        </section>)}
      {tab === 'lots' && (
        <section className="card card-flush"><h2 className="panel-title p-5 pb-3">Lots</h2>
          {lots.length === 0 ? <p className="px-5 pb-5 text-sm muted">No lots.</p> : (
          <div className="ds-table-wrap"><table className="table"><thead><tr><th>Lot</th><th>Available (kg)</th><th>Reserved (kg)</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{lots.map((l) => (
              <tr key={l.id}><td className="font-semibold">{l.lot_code}</td><td>{l.qty_available}</td><td>{l.qty_reserved}</td>
                <td><Badge tone={LOT_TONE[l.status] ?? 'neutral'}>{sentenceCase(l.status)}</Badge>{l.quarantined_by_kind && <div className="text-xs muted">by {sentenceCase(l.quarantined_by_kind).toLowerCase()}</div>}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {can('inventory:quarantine') && l.status === 'active' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason(`Quarantine lot ${l.lot_code}?`,
                    'Quarantine reason', 'Quarantine lot', (reason) => post(`/admin/lots/${l.id}/quarantine`, { reason }), 'Quarantined.', true)}>Quarantine</button>}
                  {can('inventory:quarantine') && l.status === 'quarantined' && <button className="btn btn-sm" disabled={busy} onClick={() => void withReason(`Release lot ${l.lot_code}?`,
                    'Release reason', 'Release lot', (reason) => post(`/admin/lots/${l.id}/release`, { reason }), 'Released.')}>Release</button>}
                  {can('inventory:quarantine') && l.status === 'quarantined' && l.qty_available === '0.000' && l.qty_reserved === '0.000' &&
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void withReason(`Close lot ${l.lot_code}?`, 'Close reason', 'Close lot',
                      (reason) => post(`/admin/lots/${l.id}/close`, { reason }), 'Closed.', true)}>Close</button>}
                </td></tr>))}</tbody></table></div>)}
        </section>)}

      {tab === 'finance' && <FinanceConsole userId={me.id} />}
      {tab === 'disputes' && <DisputesConsole roles={roles} />}
      {tab === 'reports' && <ReportsConsole />}
      {tab === 'audit' && <AuditConsole />}
      {tab === 'academy' && <AcademyConsole roles={roles} />}

      {tab === 'flags' && (
        <section className="card card-flush"><h2 className="panel-title p-5 pb-1">Open fraud flags</h2>
          <p className="px-5 pb-3 muted text-xs">Flags are information for reviewers; nothing is decided automatically.</p>
          {flags.length === 0 ? <p className="px-5 pb-5 text-sm muted">No open flags.</p> : (
          <div className="ds-table-wrap"><table className="table">
            <thead><tr><th>Raised</th><th>Rule</th><th>Severity</th><th>Concerns</th></tr></thead>
            <tbody>{flags.map((f) => (
              <tr key={f.id}><td>{formatDateTime(f.created_at)}</td><td>{sentenceCase(f.rule_code)}</td>
                <td><Badge tone={SEVERITY_TONE[f.severity] ?? 'neutral'}>{sentenceCase(f.severity)}</Badge></td><td>{sentenceCase(f.resource_type)}</td></tr>))}</tbody>
          </table></div>)}
        </section>)}
    </div>
  );
}
