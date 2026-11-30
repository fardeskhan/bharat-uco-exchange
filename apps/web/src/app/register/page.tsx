'use client';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { Icon } from '@/components/icons';
import { OrgType, rememberedType, rememberType, RoleOptions, StepCard } from '@/components/onboarding';

// Registration (reference screen 03): choose the business role, then create the user account (§13.2 POST /auth/register).
// The organization itself is created after email verification, in /onboarding (business details, KYC, status), because
// creating an organization requires a verified email (§11.2).

function Register() {
  const params = useSearchParams();
  const pre = params.get('type');
  const [type, setType] = useState<OrgType | null>(pre === 'aggregator' || pre === 'buyer' || pre === 'generator' ? pre : null);
  const [stage, setStage] = useState<'role' | 'account' | 'sent'>('role');
  const [sent, setSent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!type) setType(rememberedType()); }, [type]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const mobile = String(f.get('mobile') ?? '').replace(/\s+/g, '');
    try {
      const res = await api<{ message: string }>('/auth/register', { method: 'POST', ...json({
        name: String(f.get('name')).trim(), email: String(f.get('email')).trim(), password: f.get('password'),
        ...(mobile ? { mobile: mobile.startsWith('+91') ? mobile : `+91${mobile}` } : {}),
        consents: f.get('terms') ? [{ purpose: 'platform_terms', notice_version: 'pilot-draft' }] : [] }) });
      if (type) rememberType(type);
      setSent(res.message);
      setStage('sent');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (stage === 'sent') {
    return (
      <StepCard step={1} total={3} title="Check your email" subtitle="One more step before your business details">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="check" size={30} /></span>
          <p>{sent}</p>
          <p className="text-sm muted">Open the link in the email to verify your address, then sign in. You will continue with your business details and KYC documents.</p>
          <Link href="/login" className="btn btn-block">Go to sign in <Icon name="arrowRight" size={17} /></Link>
        </div>
      </StepCard>);
  }

  if (stage === 'role') {
    return (
      <StepCard step={1} total={3} title="Create Your Account" subtitle="Choose your business role to continue">
        <RoleOptions value={type} onChange={setType} />
        <button type="button" className="btn btn-block mt-6 h-11" disabled={!type} onClick={() => setStage('account')}>Continue <Icon name="arrowRight" size={17} /></button>
        <p className="mt-4 text-center text-sm muted">Already registered? <Link href="/login" className="font-semibold" style={{ color: 'var(--brand)' }}>Sign in</Link></p>
      </StepCard>);
  }

  return (
    <StepCard step={1} total={3} title="Your Account" subtitle="The person who will manage this business on Bharat UCO Exchange" onBack={() => setStage('role')}>
      <form onSubmit={submit} className="space-y-4">
        <div><label className="label" htmlFor="name">Full name *</label><input className="input" id="name" name="name" required minLength={2} autoComplete="name" /></div>
        <div><label className="label" htmlFor="email">Business email *</label><input className="input" id="email" name="email" type="email" required autoComplete="email" /></div>
        <div><label className="label" htmlFor="mobile">Mobile number</label>
          <div className="flex"><span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-l-lg border border-r-0 px-3 text-sm font-medium" style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-2)' }}>IN +91</span>
            <input className="input rounded-l-none" id="mobile" name="mobile" inputMode="numeric" pattern="[6-9]\d{9}" placeholder="98765 43210" autoComplete="tel-national" /></div></div>
        <div><label className="label" htmlFor="password">Password * (at least 10 characters)</label>
          <input className="input" id="password" name="password" type="password" required minLength={10} autoComplete="new-password" /></div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="terms" required className="mt-1" />
          <span>I agree to the platform terms and privacy notice (pilot draft, pending counsel review).</span>
        </label>
        {error && <p className="error text-sm" role="alert">{error}</p>}
        <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Creating…' : 'Continue'} {!busy && <Icon name="arrowRight" size={17} />}</button>
      </form>
    </StepCard>
  );
}

export default function RegisterPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Register /></Suspense>;
}
