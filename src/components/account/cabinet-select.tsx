import type {ComponentProps} from 'react';
import {ChevronDown} from 'lucide-react';
import {Spinner} from '@/components/ui/loading';

export function CabinetSelect({pageSize, ...props}: ComponentProps<'select'> & {pageSize?: boolean}) {
  return <span className={pageSize ? 'cabinet-select cabinet-page-size' : 'cabinet-select'}>
    <select {...props} />
    <span aria-hidden="true">{props['aria-busy'] ? <Spinner /> : <ChevronDown />}</span>
  </span>;
}
