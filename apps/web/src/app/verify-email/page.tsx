'use client';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';

function Verify() {
  const token = useSearchParams().get('token');
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!token) { setState('error'); setMsg('The link is missing its token.'); return; }
    api('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) })
      .then(() => setState('ok'))
      .catch((e) => { setState('error'); setMsg(e instanceof ApiError ? e.message : 'Something went wrong.'); });
  }, [token]);

  if (state === 'working') return <p className="muted">Verifying…</p>;
  if (state === 'error') return <p className="error" role="alert">{msg}</p>;
  return <div className="card max-w-md"><h1 className="text-xl font-bold">Email verified</h1><p className="mt-2"><Link className="btn" href="/login">Sign in</Link></p></div>;
}

export default function VerifyEmailPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Verify /></Suspense>;
}
