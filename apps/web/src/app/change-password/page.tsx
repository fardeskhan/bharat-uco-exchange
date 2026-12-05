'use client';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { PASSWORD_MIN, passwordRules, rules, validate } from '@/lib/validation';
import { Field } from '@/components/ds';
import { BrandMark, Icon } from '@/components/icons';

// Signed-in password change (§16.5). An account provisioned with an initial password is sent here first and can do nothing
// else until it sets a new one; staff then enrol two-factor authentication in Settings before any admin screen opens.

type Errors = { current?: string; password?: string; confirm?: string };

export default function ChangePasswordPage() {
  const router = useRouter();
  const { me, reload } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const forced = Boolean(me?.password_change_required);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const current = String(f.get('current') ?? '');
    const next = String(f.get('password') ?? '');
    const errors: Errors = validate({ current, password: next }, { current: [rules.required('Current password')], password: passwordRules('New password') });
    if (!errors.password && next === current && current) errors.password = 'Choose a password different from the current one.';
    if (!errors.password && next !== String(f.get('confirm') ?? '')) errors.confirm = 'The two new passwords do not match.';
    setFieldErrors(errors);
    const first = (['current', 'password', 'confirm'] as const).find((k) => errors[k]);
    if (first) { document.getElementsByName(first)[0]?.focus(); return; }
    setBusy(true);
    try {
      await api('/auth/password/change', { method: 'POST', ...json({ current_password: current, new_password: next }) });
      await reload();
      router.push(me && me.platform_roles.length > 0 && !me.mfa_enabled ? '/settings' : '/dashboard');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="card mx-auto w-full max-w-[440px] space-y-5 p-7 md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex flex-col items-center text-center">
        <BrandMark size={48} />
        <h1 className="mt-6 text-[24px] font-bold">{forced ? 'Set your own password' : 'Change your password'}</h1>
        <p className="mt-1 muted">{forced ? 'Your account was created with an initial password. Choose a new one to continue.'
          : `At least ${PASSWORD_MIN} characters. Your other devices are signed out.`}</p>
      </div>
      <Field label="Current password" required error={fieldErrors.current}>
        {(p) => <input className="input" name="current" type="password" maxLength={200} autoComplete="current-password" {...p} />}
      </Field>
      <Field label="New password" required error={fieldErrors.password} hint={`At least ${PASSWORD_MIN} characters.`}>
        {(p) => <input className="input" name="password" type="password" maxLength={200} autoComplete="new-password" {...p} />}
      </Field>
      <Field label="Repeat the new password" required error={fieldErrors.confirm}>
        {(p) => <input className="input" name="confirm" type="password" maxLength={200} autoComplete="new-password" {...p} />}
      </Field>
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Please wait…' : 'Change password'} {!busy && <Icon name="arrowRight" size={17} />}</button>
    </form>
  );
}
