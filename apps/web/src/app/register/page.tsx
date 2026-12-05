'use client';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { registerError } from '@/lib/register-errors';
import { hasErrors, rules, validate } from '@/lib/validation';
import { Field } from '@/components/ds';
import { Icon } from '@/components/icons';
import { OrgType, rememberedType, rememberType, RoleOptions, StepCard } from '@/components/onboarding';

// Registration (reference screen 03): choose the business role, then create the user account (§13.2 POST /auth/register).
// The organization itself is created after email verification, in /onboarding (business details, KYC, status), because
// creating an organization requires a verified email (§11.2). A duplicate email gets the same answer as a new one (F-01,
// SPEC-12); a mobile number that is already registered is a 409 shown next to the mobile field.

type FieldName = 'name' | 'email' | 'mobile' | 'password';
const SPEC = {
  name: [rules.required('Full name'), rules.minLength(2, 'Full name')],
  email: [rules.required('Business email'), rules.email()],
  mobile: [rules.indianMobile()],
  password: [rules.required('Password'), rules.minLength(10, 'Password')],
};

function Register() {
  const params = useSearchParams();
  const pre = params.get('type');
  const [type, setType] = useState<OrgType | null>(pre === 'aggregator' || pre === 'buyer' || pre === 'generator' ? pre : null);
  const [stage, setStage] = useState<'role' | 'account' | 'sent'>('role');
  const [sent, setSent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [termsError, setTermsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!type) setType(rememberedType()); }, [type]);
  const clear = (k: FieldName) => () => setFieldErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = new FormData(e.currentTarget);
    const values = { name: String(f.get('name') ?? '').trim(), email: String(f.get('email') ?? '').trim(),
      mobile: String(f.get('mobile') ?? '').replace(/\s+/g, ''), password: String(f.get('password') ?? '') };
    const errors = validate(values, SPEC);
    setFieldErrors(errors);
    setTermsError(f.get('terms') ? null : 'Please agree to the platform terms and privacy notice to continue.');
    if (!f.get('terms') && !hasErrors(errors)) { document.getElementsByName('terms')[0]?.focus(); return; }
    if (hasErrors(errors)) {
      const first = (['name', 'email', 'mobile', 'password'] as FieldName[]).find((k) => errors[k]);
      if (first) document.getElementsByName(first)[0]?.focus();
      return;
    }
    setBusy(true);
    try {
      const mobile = values.mobile.replace(/^\+91/, '');
      const res = await api<{ message: string }>('/auth/register', { method: 'POST', ...json({
        name: values.name, email: values.email, password: values.password,
        ...(mobile ? { mobile: `+91${mobile}` } : {}),
        consents: f.get('terms') ? [{ purpose: 'platform_terms', notice_version: 'pilot-draft' }] : [] }) });
      if (type) rememberType(type);
      setSent(res.message);
      setStage('sent');
    } catch (err) {
      const r = registerError(err);
      if (r.field === 'mobile') { setFieldErrors({ mobile: r.message }); document.getElementsByName('mobile')[0]?.focus(); }
      else setError(r.message);
    } finally {
      setBusy(false);
    }
  }

  if (stage === 'sent') {
    return (
      <StepCard step={1} total={3} title="Check your email" subtitle="One more step before your business details">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="check" size={30} /></span>
          <p role="status">{sent}</p>
          <p className="text-sm muted">Open the link in the email to verify your address, then sign in. You will continue with your business details and KYC documents.</p>
          <Link href="/login" className="btn btn-block">Go to sign in <Icon name="arrowRight" size={17} /></Link>
        </div>
      </StepCard>);
  }

  if (stage === 'role') {
    return (
      <StepCard step={1} total={3} title="Create Your Account" subtitle="Choose your business role to continue">
        <RoleOptions value={type} onChange={setType} />
        <button type="button" className="btn btn-block mt-6 h-11" disabled={!type} onClick={() => setStage('account')}>Continue <Icon name="arrowRight" size={17} /></button>
        <p className="mt-4 text-center text-sm muted">Already registered? <Link href="/login" className="font-semibold" style={{ color: 'var(--brand)' }}>Sign in</Link></p>
      </StepCard>);
  }

  return (
    <StepCard step={1} total={3} title="Your Account" subtitle="The person who will manage this business on Bharat UCO Exchange" onBack={() => setStage('role')}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Full name" required error={fieldErrors.name}>
          {(p) => <input className="input" name="name" autoComplete="name" onChange={clear('name')} {...p} />}
        </Field>
        <Field label="Business email" required error={fieldErrors.email} hint="We send a verification link to this address.">
          {(p) => <input className="input" name="email" type="email" autoComplete="email" onChange={clear('email')} {...p} />}
        </Field>
        <Field label="Mobile number" error={fieldErrors.mobile} hint="Optional. 10 digits; used for sign-in codes once verified.">
          {(p) => (
            <div className="flex"><span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-l-lg border border-r-0 px-3 text-sm font-medium" style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-2)' }} aria-hidden="true">IN +91</span>
              <input className="input rounded-l-none" name="mobile" inputMode="numeric" placeholder="98765 43210" autoComplete="tel-national" onChange={clear('mobile')} {...p} /></div>)}
        </Field>
        <Field label="Password" required error={fieldErrors.password} hint="At least 10 characters.">
          {(p) => <input className="input" name="password" type="password" autoComplete="new-password" onChange={clear('password')} {...p} />}
        </Field>
        <div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="terms" className="mt-1" aria-required="true" aria-invalid={termsError ? true : undefined}
              aria-describedby={termsError ? 'terms-error' : undefined} onChange={() => setTermsError(null)} />
            <span>I agree to the platform terms and privacy notice (pilot draft, pending counsel review).</span>
          </label>
          {termsError && <p id="terms-error" className="ds-field-error" role="alert">{termsError}</p>}
        </div>
        {error && <p className="error text-sm" role="alert">{error}</p>}
        <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Creating…' : 'Continue'} {!busy && <Icon name="arrowRight" size={17} />}</button>
      </form>
    </StepCard>
  );
}

export default function RegisterPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Register /></Suspense>;
}
