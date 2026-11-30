'use client';
import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, json, setAccessToken } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { BrandMark, Icon } from '@/components/icons';
import { MobileOtpFlow } from '@/components/mobile-otp';

// Sign in (reference screen 02). Two methods, one session model:
// - Password, then the authenticator code for COSMY Group staff (v3.2 §13.2).
// - Mobile number + one-time SMS code (P1 brought forward; TM-I4, TM-T11), for accounts with a verified mobile number.
//   Staff cannot use it. Both end in the same session; the dashboard then routes by role and onboarding status.

type LoginResult = { access_token: string } | { mfa_required: true; challenge_id: string };
type Method = 'password' | 'mobile';

export default function LoginPage() {
  const router = useRouter();
  const [method, setMethod] = useState<Method>('password');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function signedIn(accessToken: string) {
    setAccessToken(accessToken);
    router.push('/dashboard');
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      if (challenge) {
        // IMPL-28: a single-use recovery code replaces the authenticator code when the device is lost.
        const factor = useRecovery ? { recovery_code: f.get('recovery_code') } : { code: f.get('code') };
        const r = await api<{ access_token: string }>('/auth/mfa/verify', { method: 'POST', ...json({ challenge_id: challenge, ...factor }) });
        signedIn(r.access_token);
        return;
      }
      const r = await api<LoginResult>('/auth/login', { method: 'POST', ...json({ email: f.get('email'), password: f.get('password') }) });
      if ('mfa_required' in r) { setChallenge(r.challenge_id); return; }
      signedIn(r.access_token);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const tab = (m: Method, label: string) => (
    <button type="button" role="tab" id={`tab-${m}`} aria-selected={method === m} aria-controls={`panel-${m}`}
      onClick={() => { setMethod(m); setError(null); }} className="rounded-md px-3 py-2 text-sm font-semibold"
      style={method === m ? { background: '#fff', boxShadow: 'var(--shadow)', color: 'var(--text)' } : { color: 'var(--muted)' }}>{label}</button>
  );

  return (
    <div className="card w-full max-w-[440px] space-y-5 p-7 md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex flex-col items-center text-center">
        <BrandMark size={48} />
        <p className="mt-1 text-[22px] font-extrabold tracking-wide">BHARAT</p>
        <p className="text-[11px] font-semibold tracking-[0.12em] muted">UCO EXCHANGE</p>
        <h1 className="mt-6 text-[24px] font-bold">{challenge ? 'Two-factor verification' : 'Welcome Back'}</h1>
        <p className="mt-1 muted">{challenge ? 'Enter the code from your authenticator app'
          : method === 'mobile' ? 'Sign in with a code sent to your verified mobile number' : 'Sign in to your business account'}</p>
      </div>
      {!challenge && (
        <div className="grid grid-cols-2 rounded-lg border p-1" style={{ borderColor: 'var(--border)' }} role="tablist" aria-label="Sign-in method">
          {tab('mobile', 'Mobile (OTP)')}{tab('password', 'Password')}
        </div>)}

      {method === 'mobile' && !challenge ? (
        <div role="tabpanel" id="panel-mobile" aria-labelledby="tab-mobile" className="space-y-4">
          <MobileOtpFlow<{ access_token: string }> requestPath="/auth/otp/request" verifyPath="/auth/otp/verify" submitLabel="Verify and sign in"
            onVerified={(r) => signedIn(r.access_token)} />
          <p className="text-center text-xs muted">Add and verify your mobile number in Settings → Security after signing in with your password.
            COSMY Group staff sign in with a password and authenticator code.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5" role={challenge ? undefined : 'tabpanel'} id="panel-password" aria-labelledby={challenge ? undefined : 'tab-password'}>
          {challenge ? (
            <div className="space-y-2">
              {useRecovery ? (
                <><label className="label" htmlFor="recovery_code">One of your recovery codes (each works once)</label>
                  <input className="input" id="recovery_code" name="recovery_code" required pattern="[A-Za-z0-9\- ]{10,14}" autoComplete="off" /></>
              ) : (
                <><label className="label" htmlFor="code">6-digit code</label>
                  <input className="input text-center text-lg tracking-[0.4em]" id="code" name="code" inputMode="numeric" pattern="\d{6}" required autoComplete="one-time-code" /></>
              )}
              <button type="button" className="text-sm underline" onClick={() => setUseRecovery(!useRecovery)}>
                {useRecovery ? 'Use the authenticator app instead' : 'Lost your device? Use a recovery code'}</button>
            </div>
          ) : (
            <>
              <div><label className="label" htmlFor="email">Business email</label>
                <input className="input" id="email" name="email" type="email" required autoComplete="email" placeholder="you@company.in" /></div>
              <div>
                <div className="flex items-center justify-between"><label className="label" htmlFor="password">Password</label>
                  <Link href="/forgot-password" className="mb-1.5 text-sm font-semibold" style={{ color: 'var(--brand)' }}>Forgot password?</Link></div>
                <input className="input" id="password" name="password" type="password" required autoComplete="current-password" /></div>
            </>
          )}
          {error && <p className="error text-sm" role="alert">{error}</p>}
          <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Please wait…' : challenge ? 'Verify' : 'Sign in'} {!busy && <Icon name="arrowRight" size={17} />}</button>
        </form>
      )}
      <p className="text-center text-sm muted">New to Bharat UCO Exchange? <Link href="/register" className="font-semibold" style={{ color: 'var(--brand)' }}>Create an account</Link></p>
    </div>
  );
}
