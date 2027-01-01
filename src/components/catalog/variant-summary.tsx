import {useTranslations} from 'next-intl';

export function VariantSummary({label, sku, compactSku}: {label: string | null; sku: string; compactSku?: boolean}) {
  const t = useTranslations(compactSku ? 'Checkout' : 'Cart');
  return <span className="text-balance text-sm text-muted-foreground">
    {[label, t('sku', {sku})].filter(Boolean).join(' · ')}
  </span>;
}
