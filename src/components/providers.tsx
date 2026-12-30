'use client';

import type {ReactNode} from 'react';
import {ThemeProvider} from 'next-themes';

export function Providers({children, nonce}: {children: ReactNode; nonce?: string}) {
  return <ThemeProvider nonce={nonce} attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>{children}</ThemeProvider>;
}
