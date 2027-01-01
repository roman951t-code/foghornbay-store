import {getTranslations} from 'next-intl/server';
import {LoadingState, Shape, SkeletonCards} from '@/components/ui/loading';

export default async function LoadingDirectory() {
  const t = await getTranslations('Directory');
  return <LoadingState label={t('loading')}>
    <Shape className="mb-8 h-10 w-80" />
    <div className="grid items-start gap-3 min-[960px]:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
      <Shape className="h-11 w-48 justify-self-end min-[960px]:hidden" />
      <div className="hidden gap-4 rounded-lg border bg-surface p-4 min-[960px]:grid">
        <Shape className="h-11 w-full" />
        <Shape className="mb-2 h-5 w-2/3" />
        {Array.from({length: 9}, (_, i) => <Shape key={i} className={i % 2 ? 'h-6 w-2/3' : 'h-6 w-5/6'} />)}
      </div>
      <div className="listing-results min-w-0">
        <Shape className="h-6 w-48" />
        <SkeletonCards listing count={8} />
      </div>
    </div>
  </LoadingState>;
}
