// These public routing constants can run at the edge without receiving any server credentials.
export const siteName = 'example-store';
export const reviewBranch = 'review';
export const defaultHost = siteName + '.hosting.example.test';
export const previewOrigin = 'https://' + reviewBranch + '--' + defaultHost;
export const productionOrigin = 'https://shop.example.test';

export type Deployment = {stage: 'preview' | 'production'; origin: string; aliasHost?: string};

export function storefrontTarget(origin: string | undefined): Deployment | null {
  if (origin === previewOrigin) return {stage: 'preview', origin};
  if (origin === productionOrigin) return {stage: 'production', origin, aliasHost: defaultHost};
  return null;
}
