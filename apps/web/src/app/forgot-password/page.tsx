'use client';
import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { rules, validate } from '@/lib/validation';
import { Field } from '@/components/ds';
import { BrandMark, Icon } from '@/components/icons';

// Forgot password (§16.5): POST /auth/password/forgot always answers 202 with the same response, whether or not the address
// has an account, so this page never reveals which addresses are registered.

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const email = String(new FormData(e.currentTarget).get('email') ?? '').trim();
    const v = validate({ email }, { email: [rules.required('Business email'), rules.email()] });
    setEmailError(v.email ?? null);
    if (v.email) { document.getElementsByName('email')[0]?.focus(); return; }
    setBusy(true);
    try {
      await api('/auth/password/forgot', { method: 'POST', ...json({ email }) });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="card w-full max-w-[440px] space-y-5 p-7 md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex flex-col items-center text-center">
        <BrandMark size={48} />
        <h1 className="mt-6 text-[24px] font-bold">{sent ? 'Check your e-mail' : 'Forgot your password?'}</h1>
        <p className="mt-1 muted" role={sent ? 'status' : undefined}>{sent
          ? 'If an account exists for that address, we have sent a link to reset the password. The link works once and expires in 30 minutes.'
          : 'Enter your business e-mail and we will send you a link to choose a new password.'}</p>
      </div>
      {!sent && (
        <Field label="Business email" required error={emailError}>
          {(p) => <input className="input" name="email" type="email" autoComplete="email" placeholder="you@company.in" onChange={() => setEmailError(null)} {...p} />}
        </Field>)}
      {error && <p className="error text-sm" role="alert">{error}</p>}
      {!sent && <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Please wait…' : 'Send reset link'} {!busy && <Icon name="arrowRight" size={17} />}</button>}
      {sent && <p className="text-center text-sm muted">Did not arrive? Check your spam folder, or <button type="button" className="font-semibold underline" onClick={() => setSent(false)}>try again</button>.</p>}
      <p className="text-center text-sm muted"><Link href="/login" className="font-semibold" style={{ color: 'var(--brand)' }}>Back to sign in</Link></p>
    </form>
  );
}
