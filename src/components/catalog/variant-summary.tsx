import {useTranslations} from 'next-intl';

export function VariantSummary({label, sku}: {label: string | null; sku: string}) {
  const t = useTranslations('Cart');
  return <span className="text-balance text-sm text-muted-foreground">
    {[label, t('sku', {sku})].filter(Boolean).join(' · ')}
  </span>;
}
