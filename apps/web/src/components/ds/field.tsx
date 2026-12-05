import { ReactNode, useId } from 'react';

export interface ControlProps {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
  'aria-required'?: true;
}

/**
 * A labelled form control with its hint and error. The control is rendered by the caller (input, select, textarea, a group)
 * and receives the id and ARIA wiring, so the label, hint and error are always announced together and the error is linked
 * to the control that caused it.
 */
export function Field({ label, hint, error, required, action, children, className = '' }: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  /** Optional link or button shown on the label's line, e.g. "Forgot password?". */
  action?: ReactNode;
  children: (props: ControlProps) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const labelEl = <label className="label" htmlFor={id}>{label}{required && <span aria-hidden="true" className="ds-required"> *</span>}</label>;
  return (
    <div className={`ds-field ${className}`.trim()}>
      {action ? <div className="flex items-center justify-between gap-3">{labelEl}<span className="mb-1.5 text-sm">{action}</span></div> : labelEl}
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, 'aria-required': required ? true : undefined })}
      {hint && <p id={hintId} className="ds-hint">{hint}</p>}
      {error && <p id={errorId} className="ds-field-error" role="alert">{error}</p>}
    </div>
  );
}
