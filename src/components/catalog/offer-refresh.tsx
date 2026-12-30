'use client';

import {useEffect} from 'react';
import {useRouter} from 'next/navigation';
import {onCatalogReturn} from '@/lib/catalog-return';
import {clearCatalogCache, hasServerOffers} from '@/lib/catalog-cache';

export function OfferRefresh() {
  const router = useRouter();
  useEffect(() => onCatalogReturn(() => {
    // Read the restored destination, not the route that mounted this persistent layout.
    clearCatalogCache();
    if (hasServerOffers(window.location)) router.refresh();
  }), [router]);
  return null;
}
