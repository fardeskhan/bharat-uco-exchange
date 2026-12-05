'use client';
import { FormEvent, useState } from 'react';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { rules, validate } from '@/lib/validation';
import { Dialog, Field, useToast } from '@/components/ds';

// MFA recovery codes (IMPL-28, §16.5). Codes are shown once, right after they are issued, and can never be retrieved again;
// regenerating them invalidates every previous code. Regeneration needs a fresh step-up (password + authenticator code), the
// same rule the API enforces (POST /auth/mfa/recovery-codes).

/** The one-time display of freshly issued codes, with copy and download. */
export function RecoveryCodesPanel({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const toast = useToast();
  const text = `Bharat UCO Exchange — two-factor recovery codes\nEach code signs you in once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
  async function copy() {
    try { await navigator.clipboard.writeText(codes.join('\n')); toast.success('Recovery codes copied.'); }
    catch { toast.error('Copying is not available in this browser. Download the codes instead.'); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    Object.assign(document.createElement('a'), { href: url, download: 'bharat-uco-recovery-codes.txt' }).click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-3 rounded-lg border p-4 text-sm" style={{ borderColor: 'var(--warning)', background: 'var(--warning-soft)' }} role="region" aria-label="New recovery codes">
      <p><strong>Save these recovery codes now.</strong> Each one signs you in once if you lose your authenticator. They will not be shown again.</p>
      <ul className="grid grid-cols-2 gap-1 font-mono" aria-label="Recovery codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy()}>Copy</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={download}>Download .txt</button>
        <button type="button" className="btn btn-sm" onClick={onDone}>I have saved them</button>
      </div>
    </div>
  );
}

/** "Generate new recovery codes": step-up dialog, then the one-time display. */
export function RegenerateRecoveryCodes() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; totp_code?: string }>({});
  const [codes, setCodes] = useState<string[] | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const values = { password: String(f.get('password') ?? ''), totp_code: String(f.get('totp_code') ?? '').replace(/\s+/g, '') };
    const errors = validate(values, { password: [rules.required('Password')],
      totp_code: [rules.required('Authenticator code'), rules.pattern(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.')] });
    setFieldErrors(errors);
    setError(null);
    if (Object.keys(errors).length) return;
    setBusy(true);
    try {
      const r = await api<{ recovery_codes: string[] }>('/auth/mfa/recovery-codes', { method: 'POST', ...json(values) });
      setCodes(r.recovery_codes);
      setOpen(false);
      toast.success('New recovery codes issued. Your previous codes no longer work.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <RecoveryCodesPanel codes={codes} onDone={() => setCodes(null)} />;
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setError(null); setFieldErrors({}); setOpen(true); }}>Generate new recovery codes</button>
      <Dialog open={open} onClose={() => setOpen(false)} busy={busy} title="Generate new recovery codes"
        description="Your current recovery codes stop working as soon as new ones are issued. Confirm it is you first.">
        <form onSubmit={submit} noValidate id="regen-recovery">
          <Field label="Password" required error={fieldErrors.password}>
            {(p) => <input className="input" name="password" type="password" autoComplete="current-password" {...p} />}
          </Field>
          <Field label="Authenticator code" required error={fieldErrors.totp_code} hint="The current 6-digit code from your authenticator app.">
            {(p) => <input className="input" name="totp_code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} {...p} />}
          </Field>
          {error && <p className="ds-field-error" role="alert">{error}</p>}
          <div className="ds-dialog-footer">
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Working…' : 'Generate codes'}</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
