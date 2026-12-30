'use client';

import {useEffect, useState} from 'react';

// Only an explicit button press changes the preference shared by tabs and locales.
export function useAnimationPause(animation: 'service' | 'promotions') {
  const key = 'foghorn.motion.v1.' + animation;
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    function restore() {
      try { setPaused(localStorage.getItem(key) === 'paused'); }
      catch { /* Controls still work in this tab when storage is blocked. */ }
    }
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) restore();
    }
    restore();
    window.addEventListener('storage', sync);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('pageshow', restore);
    };
  }, [key]);

  function rememberPause(next: boolean) {
    setPaused(next);
    try {
      if (next) localStorage.setItem(key, 'paused');
      else localStorage.removeItem(key);
    } catch { /* Storage can be disabled or full. */ }
  }

  return [paused, rememberPause] as const;
}
