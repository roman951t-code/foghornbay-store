import {createNavigation} from 'next-intl/navigation';
import {createElement, type ComponentProps} from 'react';
import {routing} from './routing';

const {Link: LocaleLink, usePathname, useRouter, getPathname} = createNavigation(routing);
export {usePathname, useRouter, getPathname};

// A visible menu or footer can otherwise issue a server request for every destination.
// Leave locale handling, refs and client navigation to next-intl.
export function Link({prefetch = false, ...props}: ComponentProps<typeof LocaleLink>) {
  return createElement(LocaleLink, {...props, prefetch});
}
