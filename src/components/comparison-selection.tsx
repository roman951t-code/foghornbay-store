'use client';

import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react';

const key = 'foghorn-compare';
type Selection = {selection: string[]; select: (slugs: string[]) => void};
const Context = createContext<Selection | null>(null);

export function useComparison() {
  const value = useContext(Context);
  if (!value) throw new Error('ComparisonProvider is missing');
  return value;
}

export function ComparisonProvider({children}: {children: ReactNode}) {
  const [selection, setSelection] = useState<string[]>([]);

  // Keep only the active pair across full document navigations in this tab.
  useEffect(() => {
    function restore() {
      try {
        const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
        if (Array.isArray(value) && value.length <= 2 && value.every(slug =>
          typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) {
          setSelection([...new Set(value)]);
        }
      } catch { /* Storage can be disabled. Keep the in-memory selection. */ }
    }
    restore();
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  const select = useCallback((slugs: string[]) => {
    setSelection(slugs);
    try {
      if (slugs.length) sessionStorage.setItem(key, JSON.stringify(slugs));
      else sessionStorage.removeItem(key);
    } catch { /* Changes still apply in the current document. */ }
  }, []);

  return <Context.Provider value={{selection, select}}>{children}</Context.Provider>;
}
