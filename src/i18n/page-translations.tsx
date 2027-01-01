'use client';

import {NextIntlClientProvider, useLocale, useMessages, type AbstractIntlMessages} from 'next-intl';
import {useMemo, type ReactNode} from 'react';

// Merge in the browser so the server never sends the shell dictionary twice.
export function PageTranslations({messages, children}: {messages: AbstractIntlMessages; children: ReactNode}) {
  const locale = useLocale();
  const shell = useMessages();
  const merged = useMemo(() => ({...shell, ...messages}), [shell, messages]);
  return <NextIntlClientProvider locale={locale} messages={merged}>{children}</NextIntlClientProvider>;
}
