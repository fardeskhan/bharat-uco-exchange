'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './errors';

/**
 * Loads one section of a page on its own: a failure shows in that section and leaves the others alone (no Promise.all that
 * blanks the page). Pass a loader made with useCallback, or null to skip. Answers that arrive after a newer load started
 * (e.g. the user switched organization) are dropped, and switching loader clears the old data at once.
 */
export function useLoad<T>(loader: (() => Promise<T>) | null) {
  const [state, setState] = useState<{ data: T | undefined; error: string | null; loading: boolean }>(
    { data: undefined, error: null, loading: loader !== null });
  const seq = useRef(0);
  const last = useRef(loader);

  const reload = useCallback(async () => {
    const n = ++seq.current;
    const changed = last.current !== loader;
    last.current = loader;
    if (!loader) { setState({ data: undefined, error: null, loading: false }); return; }
    setState((s) => ({ data: changed ? undefined : s.data, error: null, loading: true }));
    try {
      const data = await loader();
      if (n === seq.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (n === seq.current) setState((s) => ({ data: changed ? undefined : s.data, error: errorMessage(e), loading: false }));
    }
  }, [loader]);

  useEffect(() => { void reload(); }, [reload]);
  return { ...state, reload };
}
