'use client';
import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog: focus moves into it, Tab stays inside, Escape and the backdrop close it (unless `busy`), and focus returns to
 * the element that opened it. Rendered in a portal so page layout cannot clip it.
 */
export function Dialog({ open, onClose, title, description, children, footer, busy = false, size = 'md' }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const first = panel.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) { e.stopPropagation(); closeRef.current(); return; }
      if (e.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) { e.preventDefault(); return; }
      const [a, z] = [items[0], items[items.length - 1]];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className="ds-dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-desc` : undefined}
        tabIndex={-1} className={`ds-dialog ds-dialog-${size}`} aria-busy={busy || undefined}>
        <h2 id={`${id}-title`} className="ds-dialog-title">{title}</h2>
        {description && <div id={`${id}-desc`} className="ds-dialog-desc">{description}</div>}
        {children && <div className="ds-dialog-body">{children}</div>}
        {footer && <div className="ds-dialog-footer">{footer}</div>}
      </div>
    </div>,
    document.body);
}

/**
 * Confirmation for an action with consequences. `onConfirm` is awaited: the dialog stays open and shows the API's error if it
 * fails, and closes only when it succeeds. For irreversible actions, `typeToConfirm` makes the user type a word first.
 */
export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel = 'Confirm', tone = 'primary', typeToConfirm }: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  tone?: 'primary' | 'danger';
  typeToConfirm?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => { if (open) { setError(null); setTyped(''); setBusy(false); } }, [open]);
  const blocked = Boolean(typeToConfirm) && typed !== typeToConfirm;

  async function confirm() {
    setBusy(true);
    setError(null);
    try { await onConfirm(); onClose(); }
    catch (e) { setError(e instanceof Error && e.message ? e.message : 'The action did not complete.'); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} busy={busy} size="sm"
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className={tone === 'danger' ? 'btn btn-danger-solid' : 'btn'} onClick={() => void confirm()} disabled={busy || blocked}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </>}>
      {typeToConfirm && (
        <label className="block text-sm">Type <strong>{typeToConfirm}</strong> to confirm
          <input className="input mt-1" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>)}
      {error && <p className="ds-field-error" role="alert">{error}</p>}
    </Dialog>
  );
}
