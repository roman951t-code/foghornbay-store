'use client';

import {lazy, Suspense, useState} from 'react';
import {useTranslations} from 'next-intl';
import {Scale} from 'lucide-react';
import {useComparison} from './comparison-selection';
import {Button} from './ui/button';
import {Dialog, DialogContent, DialogTrigger} from './ui/dialog';
import {LoadingState} from './ui/loading';
import './comparison.css';

const Comparison = lazy(() => import('./comparison'));

export function HeaderCompare() {
  const t = useTranslations('Compare');
  const store = useTranslations('Store');
  const {selection, select} = useComparison();
  const label = selection.length ? t('count', {count: selection.length}) : t('trigger');
  const [hideTip, setHideTip] = useState(false);
  return <Dialog onOpenChange={() => setHideTip(true)}>
    <DialogTrigger asChild>
      <Button variant="icon" className="header-compare shrink-0 border-0" aria-label={label}
        onPointerEnter={() => setHideTip(false)} onFocus={() => setHideTip(false)}
        onKeyDown={event => {if (event.key === 'Escape') setHideTip(true);}}>
        <Scale aria-hidden="true" />
        {selection.length > 0 && <span aria-hidden="true"
          className="compare-count pointer-events-none absolute end-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-caption leading-none font-semibold tabular-nums text-primary-foreground">
          {selection.length}
        </span>}
        {!hideTip && <span className="card-action-caption" aria-hidden="true">{t('trigger')}</span>}
      </Button>
    </DialogTrigger>
    <DialogContent title={t('title')} closeLabel={store('close')} className="compare-dialog"
      bodyClassName="compare-body" headerContent={<div aria-hidden="true" className="compare-title">
        <Scale size={23} />{t('title')}
      </div>}>
      <Suspense fallback={<LoadingState label={store('loading')} />}>
        <Comparison selection={selection} select={select} />
      </Suspense>
    </DialogContent>
  </Dialog>;
}
