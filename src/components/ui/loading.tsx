import type {ReactNode} from 'react';
import {cn} from '@/lib/utils';

export function Spinner() {
  return <span className="store-spinner" aria-hidden="true" />;
}

export function LoadingState({label, children}: {label: string; children?: ReactNode}) {
  return <div role="status" className="min-w-0">
    <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{label}</p>
    {children && <div aria-hidden="true" className="store-skeleton mt-4">{children}</div>}
  </div>;
}

export function Shape({className}: {className: string}) {
  return <span className={cn('block max-w-full rounded-md bg-skeleton', className)} />;
}

export function SkeletonRows({count, compact = false}: {count: number; compact?: boolean}) {
  return <div className="grid gap-3">
    {Array.from({length: count}, (_, index) => <div key={index}
      className={compact ? 'flex items-center gap-3' : 'flex items-center gap-4 rounded-lg border bg-surface p-4'}>
      <Shape className={compact ? 'size-14 shrink-0' : 'size-16 shrink-0 sm:size-28'} />
      <div className="grid min-w-0 flex-1 gap-3">
        <Shape className={index % 2 ? 'h-4 w-3/5' : 'h-4 w-4/5'} />
        <Shape className="h-3 w-2/5" />
        {!compact && <Shape className="h-5 w-1/3" />}
      </div>
    </div>)}
  </div>;
}

export function QuoteSkeleton() {
  return <div className="store-skeleton grid gap-5" aria-hidden="true">
    <Shape className="h-28 w-full" />
    <SkeletonRows compact count={3} />
    <Shape className="h-4 w-4/5" />
    <Shape className="h-4 w-3/5" />
    <Shape className="h-6 w-full" />
  </div>;
}

export function SkeletonCards({listing = false, count = 6}: {listing?: boolean; count?: number}) {
  return <div className={listing ? 'product-grid' : 'cabinet-products'}>
    {Array.from({length: count}, (_, index) => <div key={index}
      className="min-w-0 overflow-hidden rounded-xl border bg-surface">
      <Shape className="aspect-[240/220] rounded-none" />
      <div className="grid gap-2 p-3">
        <Shape className="h-4 w-[90%]" />
        <Shape className="h-4 w-3/5" />
        <Shape className="mt-2 h-6 w-1/2" />
        <Shape className="h-3.5 w-2/5" />
      </div>
    </div>)}
  </div>;
}
