'use client';
import { useCallback, useRef, useState } from 'react';
import { newIdempotencyKey } from './api';
import { errorMessage } from './errors';

/**
 * Runs a user action (a button or form submit) with one busy flag, one error and one notice per page.
 *
 * Idempotency is per action, not per HTTP call: run() hands `fn` a key for its write and keeps that key until the action
 * succeeds. Pressing the button again after a lost response therefore replays the stored result instead of writing
 * twice (§13.1); after a refused request the API has already released the key, so a corrected retry goes through. Use a
 * distinct `slot` for each different action on the page. A second run while one is in progress is ignored.
 */
export function useAction(after?: () => unknown) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());

  const run = useCallback(async <T,>(slot: string, fn: (idempotencyKey: string) => Promise<T>,
    done: string | ((result: T) => string)): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true); setError(null); setNotice(null);
    const key = keys.current.get(slot) ?? newIdempotencyKey();
    keys.current.set(slot, key);
    try {
      const result = await fn(key);
      keys.current.delete(slot);
      setNotice(typeof done === 'function' ? done(result) : done);
      try { await after?.(); } catch (e) { setError(errorMessage(e)); }
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [after]);

  return { busy, error, notice, setError, setNotice, run };
}
