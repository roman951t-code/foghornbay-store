import type {ReactNode} from 'react';
import {StoreShell} from '@/components/store-shell';

export default function CatalogLayout({children}: {children: ReactNode}) {
  return <StoreShell scope="listing">{children}</StoreShell>;
}
