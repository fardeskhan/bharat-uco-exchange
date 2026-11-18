'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh, setAccessToken } from '@/lib/api';

interface Me {
  name: string;
  email: string;
  status: string;
  email_verified: boolean;
  platform_roles: string[];
  mfa_enabled?: boolean;
  session_mfa_verified?: boolean;
  organizations: { org_id: string; org_type: string; legal_name: string; role: string; verification_status: string; status: string }[];
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', pending_review: 'Pending review', info_requested: 'Action needed', verified: 'Verified',
  rejected: 'Rejected', expired: 'Expired', revoked: 'Revoked',
};

export default function Dashboard() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMe(await api<Me>('/me'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (await refresh()) return load();
        router.push('/login');
        return;
      }
      setError(e instanceof ApiError ? e.message : 'Something went wrong.');
    }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function createOrg(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const body: Record<string, string> = {};
    for (const k of ['org_type', 'legal_name', 'pan', 'gstin', 'gstin_exemption_reason', 'pincode', 'district', 'state']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) body[k] = v;
    }
    try {
      await api('/orgs', { method: 'POST', body: JSON.stringify(body), idempotent: true });
      (e.target as HTMLFormElement).reset();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? `${err.message}${err.requestId ? ` (request ${err.requestId})` : ''}` : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  const [mfa, setMfa] = useState<{ secret: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  async function setupMfa() {
    setError(null);
    try { setMfa(await api<{ secret: string }>('/auth/mfa/setup', { method: 'POST' })); } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }
  async function enableMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code'));
    setBusy(true);
    try {
      const r = await api<{ recovery_codes: string[] }>('/auth/mfa/enable', { method: 'POST', body: JSON.stringify({ code }) });
      setMfa(null);
      setRecoveryCodes(r.recovery_codes); // IMPL-28: shown once, never retrievable again
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    router.push('/login');
  }

  if (!me) return <p className="muted">{error ?? 'Loading…'}</p>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Welcome, {me.name}</h1>
          <p className="muted text-sm">{me.email}{me.platform_roles.length > 0 && ` · COSMY staff: ${me.platform_roles.join(', ')}`}</p>
        </div>
        <button className="btn" onClick={logout}>Sign out</button>
      </div>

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
          <button className="btn" disabled={busy} onClick={setupMfa}>Set up an authenticator app</button>)}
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
                <span><strong>{o.legal_name}</strong> <span className="muted text-sm">· {o.org_type} · {o.role.replace('org_', '').replace(/_/g, ' ')}</span></span>
                <span className="flex items-center gap-2">
                  <Link className="text-sm underline" href={`/org?org=${o.org_id}`}>{o.role === 'org_owner' ? 'Manage' : 'Open'}</Link>
                  {o.org_type !== 'buyer' && o.verification_status === 'verified' &&
                    <Link className="text-sm underline" href={`/collections?org=${o.org_id}`}>Collections</Link>}
                  {o.org_type === 'aggregator' && o.verification_status === 'verified' && o.role !== 'collection_agent' &&
                    <Link className="text-sm underline" href={`/inventory?org=${o.org_id}`}>Inventory</Link>}
                  {o.org_type !== 'generator' && o.verification_status === 'verified' && o.role !== 'collection_agent' &&
                    <Link className="text-sm underline" href="/marketplace">Marketplace</Link>}
                  {o.org_type !== 'generator' && o.verification_status === 'verified' && o.role !== 'collection_agent' &&
                    <Link className="text-sm underline" href={`/deals?org=${o.org_id}`}>Deals</Link>}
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
          {error && <p className="error text-sm sm:col-span-2" role="alert">{error}</p>}
          <div className="sm:col-span-2"><button className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create organization'}</button></div>
          <p className="muted text-xs sm:col-span-2">COSMY verification confirms that COSMY checked your documents. It is not a government licence.</p>
        </form>
      )}
    </div>
  );
}
