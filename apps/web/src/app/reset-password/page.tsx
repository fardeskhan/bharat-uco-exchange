'use client';
import { FormEvent, Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { PASSWORD_MIN, passwordRules, validate } from '@/lib/validation';
import { Field } from '@/components/ds';
import { BrandMark, Icon } from '@/components/icons';

// Reset password (§16.5): the single-use token from the e-mail link plus a new password (at least 10 characters, the
// server's policy). A successful reset signs the account out everywhere, so the next step is to sign in.

type Errors = { password?: string; confirm?: string };

function Reset() {
  const token = useSearchParams().get('token');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const password = String(f.get('password') ?? '');
    const confirm = String(f.get('confirm') ?? '');
    const errors: Errors = validate({ password }, { password: passwordRules('New password') });
    if (!errors.password && password !== confirm) errors.confirm = 'The two passwords do not match.';
    setFieldErrors(errors);
    if (errors.password || errors.confirm) { document.getElementsByName(errors.password ? 'password' : 'confirm')[0]?.focus(); return; }
    setBusy(true);
    try {
      await api('/auth/password/reset', { method: 'POST', ...json({ token, password }) });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="card w-full max-w-[440px] space-y-5 p-7 text-center md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
        <h1 className="text-[24px] font-bold">Reset link incomplete</h1>
        <p className="error" role="alert">This link has no reset token. Open the link from the e-mail again, or request a new one.</p>
        <Link className="btn btn-block" href="/forgot-password">Request a new link <Icon name="arrowRight" size={17} /></Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="card w-full max-w-[440px] space-y-5 p-7 md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex flex-col items-center text-center">
        <BrandMark size={48} />
        <h1 className="mt-6 text-[24px] font-bold">{done ? 'Password changed' : 'Choose a new password'}</h1>
        <p className="mt-1 muted" role={done ? 'status' : undefined}>{done ? 'You have been signed out on every device. Sign in with your new password.'
          : `At least ${PASSWORD_MIN} characters. Resetting signs you out on every device.`}</p>
      </div>
      {!done && (
        <>
          <Field label="New password" required error={fieldErrors.password} hint={`At least ${PASSWORD_MIN} characters.`}>
            {(p) => <input className="input" name="password" type="password" maxLength={200} autoComplete="new-password" {...p} />}
          </Field>
          <Field label="Repeat the new password" required error={fieldErrors.confirm}>
            {(p) => <input className="input" name="confirm" type="password" maxLength={200} autoComplete="new-password" {...p} />}
          </Field>
        </>
      )}
      {error && <p className="error text-sm" role="alert">{error}</p>}
      {done
        ? <Link className="btn btn-block h-11" href="/login">Sign in <Icon name="arrowRight" size={17} /></Link>
        : <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Please wait…' : 'Change password'} {!busy && <Icon name="arrowRight" size={17} />}</button>}
      {error && !done && <p className="text-center text-sm muted">Link expired or already used? <Link href="/forgot-password" className="font-semibold" style={{ color: 'var(--brand)' }}>Request a new one</Link></p>}
    </form>
  );
}

export default function ResetPasswordPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Reset /></Suspense>;
}
