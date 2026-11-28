'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError, json, refresh } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { Icon } from '@/components/icons';

// Accept an organization invitation (§13.3). The invitation is tied to the invited email (TM-I5): sign in with it first.
export default function Invite() {
  const [state, setState] = useState<'working' | 'done' | 'login' | 'error'>('working');
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      const token = new URLSearchParams(window.location.search).get('token');
      if (!token) { setState('error'); setError('This link has no invitation token.'); return; }
      try {
        await api('/orgs/invitations/accept', { method: 'POST', ...json({ token }) });
        setState('done');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) { setState('login'); return; }
        setState('error');
        setError(errorMessage(e));
      }
    })();
  }, []);

  return (
    <section className="card w-full max-w-[460px] p-7 text-center" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full" style={{ background: state === 'error' ? 'var(--danger-soft)' : 'var(--brand-soft)', color: state === 'error' ? 'var(--danger)' : 'var(--brand)' }}>
        <Icon name={state === 'done' ? 'check' : state === 'error' ? 'x' : 'team'} size={30} /></span>
      <h1 className="mt-5 text-[24px] font-bold">Organization invitation</h1>
      {state === 'working' && <p className="mt-2 muted">Accepting…</p>}
      {state === 'done' && <><p className="mt-2 muted">You have joined the organization.</p><Link className="btn btn-block mt-6" href="/dashboard">Go to your dashboard <Icon name="arrowRight" size={17} /></Link></>}
      {state === 'login' && <><p className="mt-2 muted">Sign in with the invited email address, then open this link again.</p><Link className="btn btn-block mt-6" href="/login">Sign in</Link></>}
      {state === 'error' && <p className="mt-2 error" role="alert">{error}</p>}
    </section>
  );
}
