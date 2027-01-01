import {storefrontTarget} from '@/env/origins';
import {isInformationSlug} from './information-pages';

export const isPreview = storefrontTarget(process.env.NEXT_PUBLIC_APP_URL)?.stage === 'preview';
export const presentationRoots = ['/', '/demo'];

// Paths are canonical and locale-relative. Article readers also check publication for that locale.
export function mayIndex(path: string, hasQuery: boolean) {
  return !isPreview && !hasQuery && (presentationRoots.includes(path) ||
    (path.startsWith('/') && isInformationSlug(path.slice(1))));
}
