'use client';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export type ToastTone = 'success' | 'error' | 'info';
interface ToastItem { id: number; tone: ToastTone; message: string }
interface ToastApi { show: (message: string, tone?: ToastTone) => void; success: (m: string) => void; error: (m: string) => void; info: (m: string) => void }

const Ctx = createContext<ToastApi | null>(null);
/** Success and info toasts leave on their own; errors stay until dismissed, so they are not missed. */
export const TOAST_MS = 5000;

/**
 * Toasts for the outcome of an action ("Invoice downloaded."). Two live regions: polite for success/info, assertive for errors.
 * Messages are plain text from the page or the API — never tokens or secrets.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((t) => t.id !== id)), []);
  const show = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-3), { id, tone, message }]);
  }, []);
  const api = useMemo<ToastApi>(() => ({ show, success: (m) => show(m, 'success'), error: (m) => show(m, 'error'), info: (m) => show(m, 'info') }), [show]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="ds-toasts">
        <div role="status" aria-live="polite">{items.filter((t) => t.tone !== 'error').map((t) => <Toast key={t.id} item={t} onDismiss={dismiss} />)}</div>
        <div role="alert" aria-live="assertive">{items.filter((t) => t.tone === 'error').map((t) => <Toast key={t.id} item={t} onDismiss={dismiss} />)}</div>
      </div>
    </Ctx.Provider>
  );
}

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    if (item.tone === 'error') return;
    const t = setTimeout(() => onDismiss(item.id), TOAST_MS);
    return () => clearTimeout(t);
  }, [item, onDismiss]);
  return (
    <div className={`ds-toast ds-toast-${item.tone}`}>
      <span className="ds-toast-msg">{item.message}</span>
      <button type="button" className="ds-toast-close" aria-label="Dismiss notification" onClick={() => onDismiss(item.id)}>×</button>
    </div>
  );
}

/** Inside a ToastProvider. Outside one (e.g. a test of a single component) it is a no-op rather than a crash. */
export function useToast(): ToastApi {
  return useContext(Ctx) ?? NOOP;
}
const NOOP: ToastApi = { show: () => undefined, success: () => undefined, error: () => undefined, info: () => undefined };
