'use client';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setAccessToken } from '@/lib/api';

type LoginResult = { access_token: string } | { mfa_required: true; challenge_id: string };

export default function LoginPage() {
  const router = useRouter();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      if (challenge) {
        const r = await api<{ access_token: string }>('/auth/mfa/verify', { method: 'POST', body: JSON.stringify({ challenge_id: challenge, code: f.get('code') }) });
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
        <div><label className="label" htmlFor="code">6-digit code from your authenticator app</label>
          <input className="input" id="code" name="code" inputMode="numeric" pattern="\d{6}" required autoComplete="one-time-code" /></div>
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
