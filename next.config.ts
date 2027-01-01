import {resolve} from 'node:path';
import type {NextConfig} from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import {readDeployment} from './src/env/deployment.ts';
import {storefrontTarget} from './src/env/origins.ts';

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  images: {
    // Only bundled assets can become persistent optimizer derivatives.
    localPatterns: ['demo-catalog', 'hosted-catalog', 'cart', 'brand', '_next/static/media']
      .map(directory => ({pathname: '/' + directory + '/**'})),
    formats: ['image/avif', 'image/webp'],
    qualities: [70, 75],
    // Keep small thumbnails and offer 1x and 2x candidates for the 300px card cap.
    imageSizes: [32, 48, 64, 96, 128, 256, 300, 384, 512, 600]
  },
  async headers() {
    const preview = storefrontTarget(process.env.NEXT_PUBLIC_APP_URL)?.stage === 'preview';
    // Leave caching and the document-specific script policy to the route and proxy.
    return [{source: '/:path*', headers: [
      ...(preview ? [{key: 'X-Robots-Tag', value: 'noindex, nofollow'}] : []),
      {key: 'X-Content-Type-Options', value: 'nosniff'},
      {key: 'Referrer-Policy', value: 'same-origin'},
      {key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()'}
    ]}];
  },
  logging: {incomingRequests: {ignore: [/^\/api\/auth(?:\/|$)/]}},
  agentRules: false,
};

// The production compiler already removes unused icons.
if (process.env.NODE_ENV === 'development') {
  config.webpack = webpack => {
    webpack.module.rules.push({
      test: /store-icons\.ts$/, enforce: 'pre', loader: resolve('scripts/store-icons-loader.mjs')
    });
    return webpack;
  };
}

export default function storeConfig() {
  const target = readDeployment(process.env, 'build');
  const commit = process.env.COMMIT_REF ?? '';
  // Bind diagnostics to the bundle. Never inline any runtime destination or credential.
  const release = target && /^[0-9a-f]{40}$/.test(commit) ? commit : '';
  return createNextIntlPlugin('./src/i18n/request.ts')({...config, env: {STORE_BUILD_COMMIT: release}});
}
