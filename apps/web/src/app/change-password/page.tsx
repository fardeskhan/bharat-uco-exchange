'use client';
import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useSession } from '@/lib/session';
import { BrandMark, Icon } from '@/components/icons';

// Signed-in password change (§16.5). An account provisioned with an initial password is sent here first and can do nothing
// else until it sets a new one; staff then enrol two-factor authentication in Settings before any admin screen opens.

const MIN_LENGTH = 10;

export default function ChangePasswordPage() {
  const router = useRouter();
  const { me, reload } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const forced = Boolean(me?.password_change_required);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const current = String(f.get('current') ?? '');
    const next = String(f.get('password') ?? '');
    if (next.length < MIN_LENGTH) { setError(`Use at least ${MIN_LENGTH} characters.`); return; }
    if (next !== String(f.get('confirm') ?? '')) { setError('The two new passwords do not match.'); return; }
    if (next === current) { setError('Choose a password different from the current one.'); return; }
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
    <form onSubmit={submit} className="card mx-auto w-full max-w-[440px] space-y-5 p-7 md:p-9" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex flex-col items-center text-center">
        <BrandMark size={48} />
        <h1 className="mt-6 text-[24px] font-bold">{forced ? 'Set your own password' : 'Change your password'}</h1>
        <p className="mt-1 muted">{forced ? 'Your account was created with an initial password. Choose a new one to continue.'
          : `At least ${MIN_LENGTH} characters. Your other devices are signed out.`}</p>
      </div>
      <div><label className="label" htmlFor="current">Current password</label>
        <input className="input" id="current" name="current" type="password" required maxLength={200} autoComplete="current-password" /></div>
      <div><label className="label" htmlFor="password">New password</label>
        <input className="input" id="password" name="password" type="password" required minLength={MIN_LENGTH} maxLength={200} autoComplete="new-password" /></div>
      <div><label className="label" htmlFor="confirm">Repeat the new password</label>
        <input className="input" id="confirm" name="confirm" type="password" required minLength={MIN_LENGTH} maxLength={200} autoComplete="new-password" /></div>
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Please wait…' : 'Change password'} {!busy && <Icon name="arrowRight" size={17} />}</button>
    </form>
  );
}
