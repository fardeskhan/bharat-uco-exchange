'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError, refresh } from '@/lib/api';

// Accept an organization invitation (§13.3). The invitation is tied to the invited email (TM-I5): sign in with it first.
export default function Invite() {
  const [state, setState] = useState<'working' | 'done' | 'login' | 'error'>('working');
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      const token = new URLSearchParams(window.location.search).get('token');
      if (!token) { setState('error'); setError('This link has no invitation token.'); return; }
      try {
        await api('/orgs/invitations/accept', { method: 'POST', body: JSON.stringify({ token }) });
        setState('done');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) { setState('login'); return; }
        setState('error');
        setError(e instanceof ApiError ? e.message : 'Something went wrong.');
      }
    })();
  }, []);

  return (
    <div className="card space-y-3">
      <h1 className="text-xl font-bold">Organization invitation</h1>
      {state === 'working' && <p className="muted">Accepting…</p>}
      {state === 'done' && <p>You have joined the organization. <Link className="underline" href="/dashboard">Go to your dashboard</Link>.</p>}
      {state === 'login' && <p>Sign in with the invited email address, then open this link again. <Link className="underline" href="/login">Sign in</Link></p>}
      {state === 'error' && <p className="error">{error}</p>}
    </div>
  );
}
