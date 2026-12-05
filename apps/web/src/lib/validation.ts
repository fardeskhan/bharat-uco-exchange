// Client-side form validation: the same rules the API enforces, checked before sending so the user sees them next to the field.
// The API stays the authority; its field errors are shown the same way.

export type Rule = (value: string) => string | null;

export const rules = {
  required: (what = 'This field'): Rule => (v) => (v.trim() ? null : `${what} is required.`),
  minLength: (n: number, what = 'This field'): Rule => (v) => (!v || v.length >= n ? null : `${what} must be at least ${n} characters.`),
  maxLength: (n: number, what = 'This field'): Rule => (v) => (v.length <= n ? null : `${what} must be at most ${n} characters.`),
  email: (): Rule => (v) => (!v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? null : 'Enter a valid email address.'),
  /** Indian mobile number, 10 digits starting 6–9, with or without +91 and spaces. */
  indianMobile: (): Rule => (v) => {
    if (!v) return null;
    const digits = v.replace(/[\s-]/g, '').replace(/^\+91/, '');
    return /^[6-9]\d{9}$/.test(digits) ? null : 'Enter a 10-digit Indian mobile number.';
  },
  pattern: (re: RegExp, message: string): Rule => (v) => (!v || re.test(v) ? null : message),
};

/** The server's password policy (§16.5): 10 to 200 characters. */
export const PASSWORD_MIN = 10;
export const passwordRules = (what = 'Password'): Rule[] => [rules.required(what), rules.minLength(PASSWORD_MIN, what), rules.maxLength(200, what)];

/** First failing rule per field; fields that pass are absent from the result. */
export function validate<K extends string>(values: Record<K, string>, spec: Partial<Record<K, Rule[]>>): Partial<Record<K, string>> {
  const errors: Partial<Record<K, string>> = {};
  for (const key of Object.keys(spec) as K[]) {
    for (const rule of spec[key] ?? []) {
      const msg = rule(values[key] ?? '');
      if (msg) { errors[key] = msg; break; }
    }
  }
  return errors;
}

export const hasErrors = (errors: object) => Object.keys(errors).length > 0;
