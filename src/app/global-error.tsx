'use client';

import {StandaloneRecovery} from '@/components/standalone-recovery';

export default function GlobalError({retry}: {retry: () => void}) {
  return <StandaloneRecovery retry={retry} />;
}
