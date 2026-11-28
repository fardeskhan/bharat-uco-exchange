'use client';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { Icon } from '@/components/icons';
import { StepCard } from '@/components/onboarding';

function Verify() {
  const token = useSearchParams().get('token');
  const [state, setState] = useState<'working' | 'ok' | 'error'>('working');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!token) { setState('error'); setMsg('The link is missing its token.'); return; }
    api('/auth/verify-email', { method: 'POST', ...json({ token }) })
      .then(() => setState('ok'))
      .catch((e) => { setState('error'); setMsg(errorMessage(e)); });
  }, [token]);

  return (
    <StepCard step={1} total={3} title={state === 'ok' ? 'Email verified' : state === 'error' ? 'Verification failed' : 'Verifying your email…'}>
      <div className="flex flex-col items-center gap-4 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full"
          style={{ background: state === 'error' ? 'var(--danger-soft)' : 'var(--brand-soft)', color: state === 'error' ? 'var(--danger)' : 'var(--brand)' }}>
          <Icon name={state === 'error' ? 'x' : state === 'ok' ? 'check' : 'clock'} size={30} /></span>
        {state === 'ok' && <p className="muted">Sign in to add your business details and KYC documents.</p>}
        {state === 'error' && <p className="error" role="alert">{msg}</p>}
        {state !== 'working' && <Link className="btn btn-block" href={state === 'ok' ? '/login' : '/register'}>{state === 'ok' ? 'Sign in' : 'Back to registration'} <Icon name="arrowRight" size={17} /></Link>}
      </div>
    </StepCard>
  );
}

export default function VerifyEmailPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Verify /></Suspense>;
}
