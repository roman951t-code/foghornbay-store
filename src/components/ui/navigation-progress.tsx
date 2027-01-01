'use client';

import {usePathname, useSearchParams} from 'next/navigation';
import {useTranslations} from 'next-intl';
import {useEffect, useState} from 'react';

// Keep the previous page usable during navigation, including routes that must resolve a 404 before streaming.
export function NavigationProgress() {
  const path = usePathname();
  const search = useSearchParams().toString();
  const t = useTranslations('Store');
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    function finish() {
      window.clearTimeout(timer);
      setVisible(false);
    }
    function start() {
      window.clearTimeout(timer);
      // Skip fast transitions and bound the indicator if navigation is abandoned without a commit.
      timer = window.setTimeout(() => {
        setVisible(true);
        timer = window.setTimeout(finish, 15000);
      }, 180);
    }
    window.addEventListener('store:navigation-start', start);
    window.addEventListener('store:navigation-cancel', finish);
    window.addEventListener('pagehide', finish);
    return () => {
      finish();
      window.removeEventListener('store:navigation-start', start);
      window.removeEventListener('store:navigation-cancel', finish);
      window.removeEventListener('pagehide', finish);
    };
  }, [path, search]);
  return <div role="status" className={visible ? 'store-progress' : undefined}>
    {visible && <span className="sr-only">{t('loading')}</span>}
  </div>;
}
