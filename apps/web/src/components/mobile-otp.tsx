'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatCountdown, formatIndianMobile, normalizeIndianMobile } from '@/lib/mobile';
import { Icon } from './icons';
import { OtpInput } from './otp-input';
import { TURNSTILE_SITE_KEY, Turnstile } from './turnstile';

// One-time-code flow shared by mobile sign-in (/auth/otp/*) and mobile verification (/me/mobile/*): number → code → done.
// States: entering the number, sending, entering the code (with expiry and resend countdowns), verifying, the security check
// (Turnstile) when the API asks for it, and errors. The API decides everything; this only presents it.

interface RequestResult { message: string; challenge_id: string; expires_in_s: number; resend_after_s: number }

function detail(e: unknown, key: string): number | undefined {
  const d = e instanceof ApiError ? (e.details as Record<string, unknown> | undefined) : undefined;
  const v = d?.[key];
  return typeof v === 'number' ? v : undefined;
}

export function MobileOtpFlow<T>({ requestPath, verifyPath, onVerified, submitLabel, initialMobile = '' }: {
  requestPath: string; verifyPath: string; onVerified: (result: T) => void | Promise<void>; submitLabel: string; initialMobile?: string;
}) {
  const [step, setStep] = useState<'number' | 'code'>('number');
  const [mobileText, setMobileText] = useState(initialMobile.replace(/^\+91/, ''));
  const [mobile, setMobile] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'send' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const [captchaNeeded, setCaptchaNeeded] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const onToken = useCallback((t: string | null) => setCaptchaToken(t), []);
  const onCaptchaError = useCallback((m: string) => setError(m), []);

  async function send(target: string) {
    setError(null);
    setNotice(null);
    setBusy('send');
    try {
      const r = await api<RequestResult>(requestPath, { method: 'POST', ...json({ mobile: target, ...(captchaToken ? { captcha_token: captchaToken } : {}) }) });
      const t = Date.now();
      setMobile(target);
      setChallenge(r.challenge_id);
      setExpiresAt(t + r.expires_in_s * 1000);
      setResendAt(t + r.resend_after_s * 1000);
      setCode('');
      setStep('code');
      setNotice(r.message);
      setCaptchaNeeded(false);
    } catch (e) {
      const c = e instanceof ApiError ? e.code : '';
      if (c === 'CAPTCHA_REQUIRED' || c === 'CAPTCHA_FAILED') {
        setCaptchaNeeded(true);
        setError(TURNSTILE_SITE_KEY ? (c === 'CAPTCHA_FAILED' ? 'The security check did not pass. Please complete it again.'
          : 'Please complete the security check below, then send the code again.')
          : 'A security check is needed, but it is not available here. Please sign in with your email and password.');
      } else if (c === 'OTP_COOLDOWN') {
        const wait = detail(e, 'retry_after_s') ?? 60;
        setResendAt(Date.now() + wait * 1000);
        setError(`Please wait ${formatCountdown(wait)} before requesting another code.`);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setCaptchaToken(null); // tokens are single-use; show a fresh check next time
      setCaptchaKey((k) => k + 1);
      setBusy(null);
    }
  }

  function submitNumber(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const n = normalizeIndianMobile(mobileText);
    if (!n) { setError('Enter a 10-digit Indian mobile number (it starts with 6, 7, 8 or 9).'); return; }
    void send(n);
  }

  async function verify(value = code) {
    if (!challenge || value.length !== 6) { setError('Enter the 6-digit code.'); return; }
    if (now >= expiresAt) { setError('This code has expired. Send a new code.'); return; }
    setError(null);
    setBusy('verify');
    try {
      const r = await api<T>(verifyPath, { method: 'POST', ...json({ challenge_id: challenge, code: value }) });
      setNotice(null);
      await onVerified(r);
    } catch (e) {
      const left = detail(e, 'attempts_left');
      setCode('');
      setError(left !== undefined
        ? (left > 0 ? `That code is not correct. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many incorrect attempts. Send a new code.')
        : errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const expired = step === 'code' && now >= expiresAt;
  const resendIn = Math.max(0, (resendAt - now) / 1000);
  const captcha = captchaNeeded && TURNSTILE_SITE_KEY ? <Turnstile key={captchaKey} onToken={onToken} onError={onCaptchaError} /> : null;

  if (step === 'number') {
    return (
      <form onSubmit={submitNumber} className="space-y-4" noValidate>
        <div>
          <label className="label" htmlFor="otp-mobile">Mobile number</label>
          <div className="flex">
            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-l-lg border border-r-0 px-3 text-sm font-semibold" style={{ borderColor: 'var(--border-strong)', background: 'var(--surface-2)' }}>IN +91</span>
            <input className="input rounded-l-none" id="otp-mobile" name="mobile" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210"
              value={mobileText} onChange={(e) => setMobileText(e.target.value)} aria-describedby="otp-mobile-help" maxLength={16} required />
          </div>
          <p id="otp-mobile-help" className="mt-1 text-xs muted">Indian mobile numbers only. Standard SMS charges may apply.</p>
        </div>
        {captcha}
        {error && <p className="error text-sm" role="alert">{error}</p>}
        <button className="btn btn-block h-11" disabled={busy !== null || (captchaNeeded && !captchaToken && Boolean(TURNSTILE_SITE_KEY))}>
          {busy === 'send' ? 'Sending code…' : 'Send code'} {busy === null && <Icon name="arrowRight" size={17} />}</button>
      </form>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void verify(); }} className="space-y-4">
      <div className="text-center text-sm">
        {notice && <p className="muted" role="status">{notice}</p>}
        <p className="mt-1 font-semibold">{mobile ? formatIndianMobile(mobile) : ''}
          <button type="button" className="ml-2 font-semibold underline" style={{ color: 'var(--brand)' }}
            onClick={() => { setStep('number'); setError(null); setNotice(null); setCode(''); }}>Change number</button></p>
      </div>
      <OtpInput value={code} onChange={setCode} onComplete={(v) => void verify(v)} disabled={busy !== null || expired} label="6-digit code from the SMS" />
      <p className="text-center text-xs muted" aria-live="polite">
        {expired ? 'The code has expired.' : `The code expires in ${formatCountdown((expiresAt - now) / 1000)}.`}</p>
      {captcha}
      {error && <p className="error text-sm" role="alert">{error}</p>}
      <button className="btn btn-block h-11" disabled={busy !== null || expired || code.length !== 6}>
        {busy === 'verify' ? 'Verifying…' : submitLabel} {busy === null && <Icon name="arrowRight" size={17} />}</button>
      <p className="text-center text-sm muted">Didn&apos;t get it?{' '}
        <button type="button" className="font-semibold underline disabled:no-underline disabled:opacity-60" style={{ color: 'var(--brand)' }}
          disabled={busy !== null || resendIn > 0 || (captchaNeeded && !captchaToken && Boolean(TURNSTILE_SITE_KEY))}
          onClick={() => mobile && void send(mobile)}>
          {resendIn > 0 ? `Resend in ${formatCountdown(resendIn)}` : busy === 'send' ? 'Sending…' : 'Resend code'}</button></p>
    </form>
  );
}
