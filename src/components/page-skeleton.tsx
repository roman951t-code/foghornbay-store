import {getTranslations} from 'next-intl/server';
import {LoadingState, QuoteSkeleton, Shape, SkeletonCards, SkeletonRows} from './ui/loading';

function FormSkeleton() {
  return <div className="grid min-w-0 gap-5 rounded-lg border bg-surface p-4 md:p-6">
    <Shape className="h-7 w-60" />
    {[0, 1, 2].map(index => <div key={index} className="grid gap-2">
      <Shape className="h-3.5 w-36" />
      <Shape className="h-10 w-full" />
    </div>)}
    <Shape className="h-10 w-32 justify-self-end" />
  </div>;
}

export async function AccountSkeleton({section}: {section: 'profile' | 'orders' | 'reviews' | 'viewed' | 'sessions'}) {
  const t = await getTranslations('Store');
  return <LoadingState label={t('loading')}>
    <div className="mb-6 flex gap-2 overflow-hidden">
      {Array.from({length: 6}, (_, i) => <Shape key={i} className="h-9 w-32 shrink-0 rounded-full" />)}
    </div>
    {section === 'profile' ? <FormSkeleton /> : section === 'viewed' ? <SkeletonCards /> :
      <SkeletonRows count={3} compact={section === 'sessions'} />}
  </LoadingState>;
}

export async function CheckoutSkeleton() {
  const t = await getTranslations('Checkout');
  return <LoadingState label={t('loading')}>
    <div className="checkout-layout">
      <div className="grid min-w-0 gap-6">
        <FormSkeleton />
        <Shape className="h-28 w-full" />
        <Shape className="h-28 w-full" />
      </div>
      <div className="grid min-w-0 gap-5 rounded-lg border bg-surface p-4">
        <Shape className="h-6 w-3/5" />
        <QuoteSkeleton />
        <Shape className="h-11 w-full" />
      </div>
    </div>
  </LoadingState>;
}
