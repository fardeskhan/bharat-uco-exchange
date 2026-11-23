'use client';
import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { roleLabel } from '@/lib/format';
import { FEATURES } from '@/lib/orgs';
import { can } from '@/lib/permissions';
import { useSession } from '@/lib/session';
import { useAction } from '@/lib/use-action';
import { orgHref } from '@/lib/use-org';
import { Alerts } from '@/components/ui';

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', pending_review: 'Pending review', info_requested: 'Action needed', verified: 'Verified',
  rejected: 'Rejected', expired: 'Expired', revoked: 'Revoked',
};

export default function Dashboard() {
  const session = useSession();
  const { me } = session;
  const { busy, error, notice, run } = useAction(session.reload);
  const [mfa, setMfa] = useState<{ secret: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  function createOrg(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body: Record<string, string> = {};
    for (const k of ['org_type', 'legal_name', 'pan', 'gstin', 'gstin_exemption_reason', 'pincode', 'district', 'state']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) body[k] = v;
    }
    void run('create-org', (key) => api('/orgs', { method: 'POST', idempotencyKey: key, ...json(body) }), 'Organization created.')
      .then((ok) => { if (ok) form.reset(); });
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
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Welcome, {me.name}</h1>
          <p className="muted text-sm">{me.email}{me.platform_roles.length > 0 && ` · COSMY staff: ${me.platform_roles.join(', ')}`}</p>
        </div>
        <button className="btn" onClick={() => void session.signOut()}>Sign out</button>
      </div>

      <Alerts error={error} notice={notice} />
      {!me.email_verified && <p className="card error">Verify your email address before you can create an organization.</p>}

      {me.platform_roles.length > 0 && (
        <section className="card flex flex-wrap items-center justify-between gap-2">
          <span>COSMY staff{me.session_mfa_verified ? '' : ' — sign in again with your authenticator code to use the console'}</span>
          <Link className="btn" href="/admin">Open COSMY console</Link>
        </section>)}

      <section className="card space-y-2">
        <h2 className="font-semibold">Two-factor authentication</h2>
        {recoveryCodes && (
          <div className="space-y-2 text-sm" role="status">
            <p><strong>Save these recovery codes now.</strong> Each one signs you in once if you lose your authenticator. They will not be shown again.</p>
            <ul className="grid grid-cols-2 gap-1 font-mono">{recoveryCodes.map((c) => <li key={c}>{c}</li>)}</ul>
            <button className="btn" onClick={() => setRecoveryCodes(null)}>I have saved them</button>
          </div>)}
        {me.mfa_enabled ? <p className="text-sm">Enabled. You will be asked for an authenticator code when you sign in.</p> : mfa ? (
          <form onSubmit={enableMfa} className="space-y-2 text-sm">
            <p>Add this key to your authenticator app, then enter the 6-digit code it shows.</p>
            <code className="block break-all">{mfa.secret}</code>
            <div className="flex gap-2"><input className="input" name="code" required pattern="\d{6}" inputMode="numeric" aria-label="Authenticator code" />
              <button className="btn" disabled={busy}>Enable</button></div>
          </form>) : (
          <button className="btn" disabled={busy} onClick={() => void run('mfa-setup',
            async () => setMfa(await api<{ secret: string }>('/auth/mfa/setup', { method: 'POST' })), 'Add the key below to your authenticator app.')}>
            Set up an authenticator app</button>)}
        {!me.mfa_enabled && me.platform_roles.length > 0 && <p className="text-sm">COSMY staff must use two-factor authentication.</p>}
      </section>

      <section className="card">
        <h2 className="font-semibold">Your organizations</h2>
        {me.organizations.length === 0 ? (
          <p className="muted mt-2 text-sm">No organizations yet. Create one below to start verification.</p>
        ) : (
          <ul className="mt-3 divide-y" style={{ borderColor: 'var(--border)' }}>
            {me.organizations.map((o) => (
              <li key={o.org_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span><strong>{o.legal_name}</strong> <span className="muted text-sm">· {o.org_type} · {roleLabel(o.role)}</span></span>
                <span className="flex flex-wrap items-center gap-2">
                  <Link className="text-sm underline" href={orgHref('/org', o.org_id)}>{can(o, 'org:manage') ? 'Manage' : 'Open'}</Link>
                  {FEATURES.collections(o) && <Link className="text-sm underline" href={orgHref('/collections', o.org_id)}>Collections</Link>}
                  {FEATURES.inventory(o) && <Link className="text-sm underline" href={orgHref('/inventory', o.org_id)}>Inventory</Link>}
                  {FEATURES.marketplace(o) && <Link className="text-sm underline" href={orgHref('/marketplace', o.org_id)}>Marketplace</Link>}
                  {FEATURES.deals(o) && <Link className="text-sm underline" href={orgHref('/deals', o.org_id)}>Deals</Link>}
                  <span className="chip">{STATUS_LABEL[o.verification_status] ?? o.verification_status}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {me.email_verified && (
        <form onSubmit={createOrg} className="card grid gap-4 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Create an organization</h2>
          <div><label className="label" htmlFor="org_type">Type</label>
            <select className="input" id="org_type" name="org_type" required defaultValue="generator">
              <option value="generator">Generator (restaurant, hotel, caterer, food manufacturer)</option>
              <option value="aggregator">Aggregator (UCO collector)</option>
              <option value="buyer">Buyer (e.g. biodiesel producer)</option>
            </select></div>
          <div><label className="label" htmlFor="legal_name">Legal name</label><input className="input" id="legal_name" name="legal_name" required minLength={2} /></div>
          <div><label className="label" htmlFor="pan">PAN</label><input className="input" id="pan" name="pan" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" placeholder="ABCDE1234F" /></div>
          <div><label className="label" htmlFor="gstin">GSTIN (where applicable)</label><input className="input" id="gstin" name="gstin" /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="gstin_exemption_reason">If no GSTIN, why not?</label><input className="input" id="gstin_exemption_reason" name="gstin_exemption_reason" /></div>
          <div><label className="label" htmlFor="pincode">Pincode</label><input className="input" id="pincode" name="pincode" pattern="[1-9][0-9]{5}" /></div>
          <div><label className="label" htmlFor="district">District</label><input className="input" id="district" name="district" defaultValue="Chhatrapati Sambhajinagar" /></div>
          <div><label className="label" htmlFor="state">State</label><input className="input" id="state" name="state" defaultValue="Maharashtra" /></div>
          <div className="sm:col-span-2"><button className="btn" disabled={busy}>{busy ? 'Working…' : 'Create organization'}</button></div>
          <p className="muted text-xs sm:col-span-2">COSMY verification confirms that COSMY checked your documents. It is not a government licence.</p>
        </form>
      )}
    </div>
  );
}
