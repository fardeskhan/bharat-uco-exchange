'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { formatDateTime, roleLabel } from '@/lib/format';
import { can } from '@/lib/permissions';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { MobileOtpFlow } from '@/components/mobile-otp';
import { RecoveryCodesPanel, RegenerateRecoveryCodes } from '@/components/recovery-codes';
import { Badge, useConfirm } from '@/components/ds';
import { Alerts } from '@/components/ui';
import { formatIndianMobile } from '@/lib/mobile';

// Account settings (reference screen 17): profile, security (two-factor, sessions), businesses. Business profile, team
// members and documents of an organization stay on the organization page (owner-only actions, org:manage).

type Tab = 'profile' | 'security' | 'business';
const TABS: { id: Tab; label: string; icon: 'user' | 'shield' | 'building' }[] = [
  { id: 'profile', label: 'Profile', icon: 'user' }, { id: 'security', label: 'Security', icon: 'shield' }, { id: 'business', label: 'Businesses', icon: 'building' }];

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', pending_review: 'Pending review', info_requested: 'Action needed', verified: 'Verified',
  rejected: 'Rejected', expired: 'Expired', revoked: 'Revoked' };

interface SessionRow { id: string; created_at: string; last_used_at: string | null; expires_at: string; current: boolean }

function Settings() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'profile') as Tab;
  const session = useSession();
  const { me } = session;
  const { busy, error, notice, run } = useAction(session.reload);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [mfa, setMfa] = useState<{ secret: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [changingMobile, setChangingMobile] = useState(false);
  const [mobileFlowKey, setMobileFlowKey] = useState(0);
  const sessionsL = useCallback(() => api<SessionRow[]>('/me/sessions'), []);
  const sessions = useLoad(tab === 'security' ? sessionsL : null);

  function createOrg(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body: Record<string, string> = {};
    for (const k of ['org_type', 'legal_name', 'pan', 'gstin', 'gstin_exemption_reason', 'pincode', 'district', 'state']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) body[k] = v;
    }
    void run('create-org', (key) => api<{ id: string }>('/orgs', { method: 'POST', idempotencyKey: key, ...json(body) }),
      'Organization created. Upload your KYC documents next.').then((ok) => { if (ok) form.reset(); });
  }
  function enableMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code'));
    void run('mfa-enable', async () => {
      const r = await api<{ recovery_codes: string[] }>('/auth/mfa/enable', { method: 'POST', ...json({ code }) });
      setMfa(null);
      setRecoveryCodes(r.recovery_codes); // IMPL-28: shown once, never retrievable again
    }, 'Two-factor authentication is on.');
  }

  if (!me) return <p className="muted">{session.error ?? 'Loading…'}</p>;
  return (
    <div>
      {confirmDialog}
      <h1 className="text-[26px] font-bold">Settings</h1>
      <p className="mt-1 text-[15px] muted">Manage your account and preferences</p>
      <div className="mt-6 grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <nav className="card h-fit p-2" aria-label="Settings sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" onClick={() => router.replace(`/settings?tab=${t.id}`, { scroll: false })} aria-current={tab === t.id ? 'page' : undefined}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left font-medium"
              style={{ background: tab === t.id ? 'var(--brand-soft)' : undefined, color: tab === t.id ? 'var(--brand)' : 'var(--text-2)' }}>
              <Icon name={t.icon} size={18} />{t.label}</button>))}
          <button type="button" onClick={() => void session.signOut()} className="mt-1 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left font-medium"
            style={{ color: 'var(--danger)' }}><Icon name="logout" size={18} />Sign out</button>
        </nav>
        <div className="min-w-0 space-y-6">
          <Alerts error={error} notice={notice} />
          {tab === 'profile' && (
            <section className="card space-y-5">
              <h2 className="panel-title">Profile Information</h2>
              <div className="flex items-center gap-4">
                <span className="flex h-16 w-16 items-center justify-center rounded-full text-2xl font-bold text-white" style={{ background: 'var(--brand)' }}>
                  {(me.name[0] ?? 'C').toUpperCase()}</span>
                <div className="min-w-0"><p className="text-lg font-semibold">{me.name}</p><p className="muted break-all">{me.email}</p></div>
              </div>
              <dl className="grid gap-4 sm:grid-cols-2">
                <div className="min-w-0"><dt className="label">Name</dt><dd className="input flex items-center bg-slate-50">{me.name}</dd></div>
                <div className="min-w-0"><dt className="label">Email</dt><dd className="input flex items-center gap-2 bg-slate-50"><span className="min-w-0 break-all">{me.email}</span>
                  {me.email_verified ? <span className="badge badge-green ml-auto">Verified</span> : <span className="badge badge-amber ml-auto">Not verified</span>}</dd></div>
              </dl>
              {me.platform_roles.length > 0 && <p className="text-sm">COSMY Group staff roles: {me.platform_roles.join(', ')} · <Link className="underline" href="/admin">Open COSMY Group console</Link></p>}
              <p className="text-xs muted">Name and email changes are not available in the pilot.</p>
            </section>)}
          {tab === 'security' && (
            <>
              <section className="card space-y-3" aria-labelledby="mobile-title">
                <h2 className="panel-title" id="mobile-title">Mobile number</h2>
                {me.mobile && me.mobile_verified && !changingMobile ? (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-semibold">{formatIndianMobile(me.mobile)}</span><span className="badge badge-green">Verified</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setChangingMobile(true)}>Change number</button>
                    <p className="w-full muted">{me.platform_roles.length > 0
                      ? 'COSMY Group staff sign in with a password and authenticator code; mobile sign-in is not available for staff accounts.'
                      : 'You can sign in with a one-time code sent to this number.'}</p>
                  </div>
                ) : (
                  <div className="max-w-[420px] space-y-3">
                    <p className="text-sm muted">{me.mobile && !me.mobile_verified
                      ? `${formatIndianMobile(me.mobile)} is not verified yet. Verify it with a one-time SMS code.`
                      : 'Add an Indian mobile number and verify it with a one-time SMS code. A verified number lets you sign in with a code.'}</p>
                    <MobileOtpFlow<{ mobile: string }> key={mobileFlowKey} requestPath="/me/mobile/request" verifyPath="/me/mobile/verify"
                      submitLabel="Verify number" initialMobile={me.mobile ?? ''}
                      onVerified={async () => { setChangingMobile(false); setMobileFlowKey((k) => k + 1); await session.reload(); }} />
                    {changingMobile && <button type="button" className="text-sm underline" onClick={() => setChangingMobile(false)}>Keep the current number</button>}
                  </div>)}
              </section>
              <section className="card space-y-3">
                <h2 className="panel-title">Two-factor authentication</h2>
                {recoveryCodes && <RecoveryCodesPanel codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />}
                {me.mfa_enabled ? (
                  <div className="space-y-3">
                    <p className="flex items-center gap-2 text-sm"><Badge tone="success">On</Badge>You will be asked for an authenticator code when you sign in.</p>
                    {!recoveryCodes && <div className="text-sm">
                      <p className="mb-2 muted">Lost your recovery codes, or used most of them? Issue a new set; the old ones stop working.</p>
                      <RegenerateRecoveryCodes />
                    </div>}
                  </div>) : mfa ? (
                  <form onSubmit={enableMfa} className="space-y-2 text-sm">
                    <p>Add this key to your authenticator app, then enter the 6-digit code it shows.</p>
                    <code className="block break-all rounded-lg bg-slate-50 p-3">{mfa.secret}</code>
                    <div className="flex gap-2"><input className="input max-w-[200px]" name="code" required pattern="\d{6}" inputMode="numeric" aria-label="Authenticator code" />
                      <button className="btn" disabled={busy}>Enable</button></div>
                  </form>) : (
                  <button className="btn" disabled={busy} onClick={() => void run('mfa-setup',
                    async () => setMfa(await api<{ secret: string }>('/auth/mfa/setup', { method: 'POST' })), 'Add the key below to your authenticator app.')}>
                    Set up an authenticator app</button>)}
                {!me.mfa_enabled && me.platform_roles.length > 0 && <p className="text-sm">COSMY Group staff must use two-factor authentication.</p>}
              </section>
              <section className="card card-flush">
                <h2 className="panel-title p-5 pb-3">Active sessions</h2>
                <div className="overflow-x-auto"><table className="table">
                  <thead><tr><th>Signed in</th><th>Last used</th><th>Expires</th><th /></tr></thead>
                  <tbody>
                    {sessions.error && <tr><td colSpan={4} className="error">{sessions.error}</td></tr>}
                    {(sessions.data ?? []).map((s) => (
                      <tr key={s.id}><td>{formatDateTime(s.created_at)} {s.current && <span className="badge badge-green ml-1">This device</span>}</td>
                        <td>{formatDateTime(s.last_used_at)}</td><td>{formatDateTime(s.expires_at)}</td>
                        <td>{!s.current && <button className="btn btn-danger btn-sm" disabled={busy} onClick={async () => {
                          if (await confirm({ title: 'Sign this session out?', description: 'That device will need to sign in again.', confirmLabel: 'Sign out', tone: 'danger' })) void run(`revoke-${s.id}`, () => api(`/me/sessions/${s.id}`, { method: 'DELETE' }), 'Session signed out.').then(() => sessions.reload());
                        }}>Sign out</button>}</td></tr>))}
                  </tbody></table></div>
              </section>
            </>)}
          {tab === 'business' && (
            <>
              <section className="card card-flush">
                <h2 className="panel-title p-5 pb-3">Your organizations</h2>
                {me.organizations.length === 0 ? <p className="px-5 pb-5 text-sm muted">No organizations yet. Create one below to start verification.</p> : (
                  <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Organization</th><th>Type</th><th>Your role</th><th>Verification</th><th /></tr></thead>
                    <tbody>{me.organizations.map((o) => (
                      <tr key={o.org_id}><td className="font-semibold">{o.legal_name}</td><td className="capitalize">{o.org_type}</td><td className="capitalize">{roleLabel(o.role)}</td>
                        <td><span className={`badge ${o.verification_status === 'verified' ? 'badge-green' : 'badge-amber'}`}>{STATUS_LABEL[o.verification_status] ?? o.verification_status}</span></td>
                        <td><Link className="btn btn-secondary btn-sm" href={orgHref('/org', o.org_id)}>{can(o, 'org:manage') ? 'Manage' : 'Open'}</Link></td></tr>))}</tbody>
                  </table></div>)}
              </section>
              {me.email_verified ? (
                <form onSubmit={createOrg} className="card grid gap-4 sm:grid-cols-2" id="create">
                  <h2 className="panel-title sm:col-span-2">Register a business</h2>
                  <div><label className="label" htmlFor="org_type">Business type</label>
                    <select className="input" id="org_type" name="org_type" required defaultValue={params.get('type') ?? 'aggregator'}>
                      <option value="aggregator">UCO Aggregator — I collect, consolidate and trade used cooking oil</option>
                      <option value="buyer">Manufacturer / Buyer — I purchase UCO for biodiesel or other industrial use</option>
                      <option value="generator">UCO Generator — my business generates used cooking oil</option>
                    </select></div>
                  <div><label className="label" htmlFor="legal_name">Business legal name *</label><input className="input" id="legal_name" name="legal_name" required minLength={2} /></div>
                  <div><label className="label" htmlFor="pan">PAN</label><input className="input" id="pan" name="pan" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" placeholder="ABCDE1234F" /></div>
                  <div><label className="label" htmlFor="gstin">GSTIN (where applicable)</label><input className="input" id="gstin" name="gstin" /></div>
                  <div className="sm:col-span-2"><label className="label" htmlFor="gstin_exemption_reason">If no GSTIN, why not?</label><input className="input" id="gstin_exemption_reason" name="gstin_exemption_reason" /></div>
                  <div><label className="label" htmlFor="state">State</label><input className="input" id="state" name="state" defaultValue="Maharashtra" /></div>
                  <div><label className="label" htmlFor="district">District / City</label><input className="input" id="district" name="district" defaultValue="Chhatrapati Sambhajinagar" /></div>
                  <div><label className="label" htmlFor="pincode">Pincode</label><input className="input" id="pincode" name="pincode" pattern="[1-9][0-9]{5}" /></div>
                  <div className="flex items-end"><button className="btn btn-block" disabled={busy}>{busy ? 'Working…' : 'Continue'} <Icon name="arrowRight" size={17} /></button></div>
                  <p className="text-xs muted sm:col-span-2">COSMY Group verification confirms that COSMY Group checked your documents. It is not a government licence.</p>
                </form>) : <p className="card error">Verify your email address before you can register a business.</p>}
            </>)}
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Settings /></Suspense>;
}
