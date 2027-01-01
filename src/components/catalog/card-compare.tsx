'use client';

import {Check, Scale} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useComparison} from '@/components/comparison-selection';
import {useToast} from '@/components/ui/toast';

export function CardCompare({slug, name, placement = 'card'}: {
  slug: string; name: string; placement?: 'card' | 'detail';
}) {
  const {selection, select} = useComparison();
  const t = useTranslations('Compare');
  const toast = useToast();
  const selected = selection.includes(slug);
  const label = t(selected ? 'remove' : 'add', {name});
  function toggle() {
    if (selected) select(selection.filter(item => item !== slug));
    else if (selection.length === 2) toast('info', t('limit'));
    else select([...selection, slug]);
  }
  return <button type="button" className={placement === 'detail' ? 'detail-compare' : 'card-compare'}
    title={label} aria-label={label}
    aria-pressed={selected} onClick={toggle}>
    <Scale size={20} aria-hidden="true" />
    {selected && <Check className="card-compare-check" size={14} aria-hidden="true" />}
    {placement === 'card' && <span>{t(selected ? 'selected' : 'compare')}</span>}
  </button>;
}
