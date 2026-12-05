'use client';
import { FormEvent, ReactNode, useCallback, useRef, useState } from 'react';
import { Dialog } from './dialog';
import { Field, type ControlProps } from './field';

/**
 * Accessible replacement for window.confirm / window.prompt: `await confirm({...})` resolves true or false,
 * `await askReason({...})` resolves the trimmed reason or null when cancelled, and `await askForm({...})` resolves the trimmed
 * values of several labelled fields (or null). Render the returned element once in the page.
 *
 * Unlike ConfirmDialog (which runs the action and shows its error inside the dialog), this only asks: the page runs the action
 * afterwards with its usual busy state and error display, so existing flows keep their behaviour.
 */
export interface ConfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  tone?: 'primary' | 'danger';
}
export interface ReasonOptions extends ConfirmOptions {
  label?: string;
  minLength?: number;
  maxLength?: number;
  /** The reason may be left empty: confirming with an empty box resolves '' (cancelling still resolves null). */
  optional?: boolean;
}
export interface FormField {
  name: string;
  label: string;
  kind?: 'text' | 'textarea' | 'select' | 'password' | 'date';
  options?: { value: string; label: string }[];
  defaultValue?: string;
  hint?: string;
  /** Required unless set. */
  optional?: boolean;
  /** Required only when this returns true, given all values (overrides `optional`). */
  requiredIf?: (all: Record<string, string>) => boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
  patternMessage?: string;
  inputMode?: 'decimal' | 'numeric' | 'text';
  autoComplete?: string;
  /** Extra rule, given this value and all values; returns the message to show or null. */
  check?: (value: string, all: Record<string, string>) => string | null;
}
export interface FormOptions extends ConfirmOptions { fields: FormField[] }

type Mode = 'confirm' | 'reason' | 'form';
type Value = string | boolean | Record<string, string> | null;
type Pending = { opts: ReasonOptions & Partial<FormOptions>; mode: Mode; resolve: (v: Value) => void };

/** First problem with one field's value, or null. Exported for tests. */
export function fieldProblem(f: FormField, v: string, all: Record<string, string>): string | null {
  if (!v) return (f.requiredIf ? f.requiredIf(all) : !f.optional) ? 'Please fill this in.' : null;
  if (f.minLength && v.length < f.minLength) return `Enter at least ${f.minLength} characters.`;
  if (f.maxLength && v.length > f.maxLength) return `Enter at most ${f.maxLength} characters.`;
  if (f.pattern && !f.pattern.test(v)) return f.patternMessage ?? 'This value is not in the expected format.';
  return f.check?.(v, all) ?? null;
}

const cancelValue = (mode: Mode): Value => (mode === 'confirm' ? false : null);

export function useConfirm(): {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  askReason: (o: ReasonOptions) => Promise<string | null>;
  askForm: (o: FormOptions) => Promise<Record<string, string> | null>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const current = useRef<Pending | null>(null);

  const open = useCallback((opts: Pending['opts'], mode: Mode) => new Promise<Value>((resolve) => {
    if (current.current) current.current.resolve(cancelValue(current.current.mode)); // a second ask cancels the first
    const p = { opts, mode, resolve };
    current.current = p;
    setError(null);
    setErrors({});
    setPending(p);
  }), []);

  const finish = useCallback((value: Value) => {
    const p = current.current;
    current.current = null;
    setPending(null);
    p?.resolve(value);
  }, []);

  const confirm = useCallback((o: ConfirmOptions) => open(o, 'confirm') as Promise<boolean>, [open]);
  const askReason = useCallback((o: ReasonOptions) => open(o, 'reason') as Promise<string | null>, [open]);
  const askForm = useCallback((o: FormOptions) => open(o, 'form') as Promise<Record<string, string> | null>, [open]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pending) return;
    const form = e.currentTarget;
    if (pending.mode === 'confirm') { finish(true); return; }
    const data = new FormData(form);
    if (pending.mode === 'form') {
      const fields = pending.opts.fields ?? [];
      const values = Object.fromEntries(fields.map((f) => [f.name, String(data.get(f.name) ?? '').trim()]));
      const found: Record<string, string> = {};
      for (const f of fields) { const m = fieldProblem(f, values[f.name], values); if (m) found[f.name] = m; }
      if (Object.keys(found).length) {
        setErrors(found);
        form.querySelector<HTMLElement>(`[name="${fields.find((f) => found[f.name])!.name}"]`)?.focus();
        return;
      }
      finish(values);
      return;
    }
    const min = pending.opts.minLength ?? 5;
    const max = pending.opts.maxLength ?? 1000;
    const v = String(data.get('reason') ?? '').trim();
    if (!v && pending.opts.optional) { finish(''); return; }
    const msg = !v ? 'Please fill this in.' : v.length < min ? `Enter at least ${min} characters.` : v.length > max ? `Enter at most ${max} characters.` : null;
    if (msg) { setError(msg); form.querySelector<HTMLElement>('[name="reason"]')?.focus(); return; }
    finish(v);
  }

  const o = pending?.opts;
  const control = (f: FormField) => (p: ControlProps) => {
    if (f.kind === 'textarea') return <textarea className="input" name={f.name} rows={3} defaultValue={f.defaultValue} maxLength={f.maxLength} {...p} />;
    if (f.kind === 'select') {
      return <select className="input" name={f.name} defaultValue={f.defaultValue} {...p}>
        {(f.options ?? []).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>;
    }
    return <input className="input" name={f.name} type={f.kind ?? 'text'} defaultValue={f.defaultValue} maxLength={f.maxLength}
      inputMode={f.inputMode} autoComplete={f.autoComplete ?? 'off'} {...p} />;
  };
  const dialog = (
    <Dialog open={pending !== null} onClose={() => finish(pending ? cancelValue(pending.mode) : null)} title={o?.title} description={o?.description}
      size={pending?.mode === 'form' ? 'md' : 'sm'}>
      {pending && (
        <form onSubmit={submit} noValidate className="space-y-4">
          {pending.mode === 'reason' && (
            <Field label={o?.label ?? 'Reason'} required={!o?.optional} error={error}
              hint={o?.optional ? `Optional. If given, at least ${o?.minLength ?? 5} characters.` : `At least ${o?.minLength ?? 5} characters.`}>
              {(p) => <textarea className="input" name="reason" rows={3} maxLength={o?.maxLength ?? 1000} {...p} />}
            </Field>)}
          {pending.mode === 'form' && (o?.fields ?? []).map((f) => (
            <Field key={f.name} label={f.label} required={!f.optional && !f.requiredIf} error={errors[f.name] ?? null}
              hint={f.hint ?? (f.minLength ? `At least ${f.minLength} characters.` : undefined)}>
              {control(f)}
            </Field>))}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => finish(cancelValue(pending.mode))}>Cancel</button>
            <button className={o?.tone === 'danger' ? 'btn btn-danger-solid' : 'btn'}>{o?.confirmLabel ?? 'Confirm'}</button>
          </div>
        </form>)}
    </Dialog>
  );
  return { confirm, askReason, askForm, dialog };
}
