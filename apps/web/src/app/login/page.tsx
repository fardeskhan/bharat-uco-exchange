'use client';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setAccessToken } from '@/lib/api';

type LoginResult = { access_token: string } | { mfa_required: true; challenge_id: string };

export default function LoginPage() {
  const router = useRouter();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      if (challenge) {
        // IMPL-28: a single-use recovery code replaces the authenticator code when the device is lost.
        const factor = useRecovery ? { recovery_code: f.get('recovery_code') } : { code: f.get('code') };
        const r = await api<{ access_token: string }>('/auth/mfa/verify', { method: 'POST', body: JSON.stringify({ challenge_id: challenge, ...factor }) });
        setAccessToken(r.access_token);
        router.push('/dashboard');
        return;
      }
      const r = await api<LoginResult>('/auth/login', { method: 'POST', body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) });
      if ('mfa_required' in r) { setChallenge(r.challenge_id); return; }
      setAccessToken(r.access_token);
      router.push('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card max-w-md space-y-4">
      <h1 className="text-xl font-bold">{challenge ? 'Two-factor verification' : 'Sign in'}</h1>
      {challenge ? (
        <div className="space-y-2">
          {useRecovery ? (
            <><label className="label" htmlFor="recovery_code">One of your recovery codes (each works once)</label>
              <input className="input" id="recovery_code" name="recovery_code" required pattern="[A-Za-z0-9\- ]{10,14}" autoComplete="off" /></>
          ) : (
            <><label className="label" htmlFor="code">6-digit code from your authenticator app</label>
              <input className="input" id="code" name="code" inputMode="numeric" pattern="\d{6}" required autoComplete="one-time-code" /></>
          )}
          <button type="button" className="text-sm underline" onClick={() => setUseRecovery(!useRecovery)}>
            {useRecovery ? 'Use the authenticator app instead' : 'Lost your device? Use a recovery code'}</button>
        </div>
      ) : (
        <>
          <div><label className="label" htmlFor="email">Email</label><input className="input" id="email" name="email" type="email" required autoComplete="email" /></div>
          <div><label className="label" htmlFor="password">Password</label><input className="input" id="password" name="password" type="password" required autoComplete="current-password" /></div>
        </>
      )}
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <button className="btn w-full" disabled={busy}>{busy ? 'Please wait…' : challenge ? 'Verify' : 'Sign in'}</button>
    </form>
  );
}
