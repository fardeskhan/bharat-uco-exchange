'use client';
import { FormEvent, useState } from 'react';
import { api, ApiError } from '@/lib/api';

export default function RegisterPage() {
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      const res = await api<{ message: string }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: f.get('name'),
          email: f.get('email'),
          password: f.get('password'),
          consents: f.get('terms') ? [{ purpose: 'platform_terms', notice_version: 'pilot-draft' }] : [],
        }),
      });
      setDone(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  if (done) return <div className="card max-w-md"><h1 className="text-xl font-bold">Check your email</h1><p className="mt-2 muted">{done}</p></div>;

  return (
    <form onSubmit={submit} className="card max-w-md space-y-4">
      <h1 className="text-xl font-bold">Create an account</h1>
      <div><label className="label" htmlFor="name">Full name</label><input className="input" id="name" name="name" required minLength={2} /></div>
      <div><label className="label" htmlFor="email">Email</label><input className="input" id="email" name="email" type="email" required autoComplete="email" /></div>
      <div><label className="label" htmlFor="password">Password (at least 10 characters)</label>
        <input className="input" id="password" name="password" type="password" required minLength={10} autoComplete="new-password" /></div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="terms" required className="mt-1" />
        <span>I agree to the platform terms and privacy notice (pilot draft, pending counsel review).</span>
      </label>
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <button className="btn w-full" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
    </form>
  );
}
