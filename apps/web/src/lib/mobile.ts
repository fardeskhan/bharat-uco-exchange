// Mobile number and one-time-code helpers for OTP sign-in and mobile verification. The API is the authority (India-only,
// +91 and a 6–9 first digit, TM-T11); these only shape what the user typed before it is sent.

/** "98765 43210", "+91 98765-43210", "09876543210" or "919876543210" → "+919876543210"; anything else → null. */
export function normalizeIndianMobile(input: string): string | null {
  let d = input.replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

/** "+919876543210" → "+91 98765 43210" for display. */
export function formatIndianMobile(e164: string): string {
  const d = e164.replace(/^\+91/, '');
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : e164;
}

/** The 6-digit code inside pasted text such as "Your code is 482 913." → "482913"; otherwise null. */
export function extractOtp(text: string): string | null {
  const digits = text.replace(/\D/g, '');
  return digits.length === 6 ? digits : null;
}

/** "m:ss" for a countdown in seconds. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
