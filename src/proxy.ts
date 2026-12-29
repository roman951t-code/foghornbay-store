import createMiddleware from 'next-intl/middleware';
import {NextResponse, type NextRequest} from 'next/server';
import {routing, storeLocale, storePath} from './i18n/routing';
import {isInformationSlug} from './lib/information-pages';
import {isPreview, mayIndex} from './lib/indexing';
import {storefrontTarget, type Deployment} from './env/origins';

const deployment = storefrontTarget(process.env.NEXT_PUBLIC_APP_URL);
const localize = createMiddleware(routing);
const dynamicRootPages = new Set(['cabinet', 'cart', 'catalog', 'checkout', 'demo', 'wishlist']);

function documentPolicy(nonce: string | null) {
  const dev = process.env.NODE_ENV === 'development';
  const scripts = nonce ? `'nonce-${nonce}' 'strict-dynamic'` : "'unsafe-inline'";
  return [
    "default-src 'self'", `script-src 'self' ${scripts}${dev ? " 'unsafe-eval'" : ''}`, "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
    "connect-src 'self'" + (dev ? ' ws: wss:' : ''), "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'"
  ].join('; ');
}

export function checkStoreOrigin(request: NextRequest, target: Deployment) {
  const url = request.nextUrl;
  const host = request.headers.get('host') ?? url.host;
  const canonical = new URL(target.origin);
  const trusted = host === url.host && (host === canonical.host || host === target.aliasHost);
  if (trusted && url.origin === canonical.origin) return;

  // Do not redirect API callbacks or writes across origins.
  if (!trusted || !['GET', 'HEAD'].includes(request.method) || url.pathname.startsWith('/api/')) {
    return new NextResponse(null, {status: 421, headers: {'Cache-Control': 'private, no-store'}});
  }
  canonical.pathname = url.pathname;
  canonical.search = url.search;
  return NextResponse.redirect(canonical, {status: 308, headers: {'Cache-Control': 'private, no-store'}});
}

function exclude(response: NextResponse, follow = false) {
  response.headers.set('X-Robots-Tag', follow && !isPreview ? 'noindex, follow' : 'noindex, nofollow');
  return response;
}

export default function routeStore(request: NextRequest) {
  if (deployment) {
    const response = checkStoreOrigin(request, deployment);
    if (response) return response.status === 421 || isPreview ? exclude(response) : response;
  }
  if (request.nextUrl.pathname.startsWith('/api/') || request.nextUrl.pathname.startsWith('/local-catalog/')) {
    return exclude(NextResponse.next());
  }
  if (['/robots.txt', '/sitemap.xml'].includes(request.nextUrl.pathname)) {
    return isPreview ? exclude(NextResponse.next()) : NextResponse.next();
  }
  const path = request.nextUrl.pathname.replace(/^\/(uk|en)(?=\/|$)/, '') || '/';
  // The demo has no imported product IDs.
  if (path === '/cabinet/wishlist' && ['GET', 'HEAD'].includes(request.method)) {
    const destination = request.nextUrl.clone();
    destination.pathname = storePath(storeLocale(request.nextUrl.pathname.split('/')[1]), '/wishlist');
    return exclude(NextResponse.redirect(destination, 308));
  }
  let slug = path.slice(1);
  try { slug = decodeURIComponent(slug); } catch { /* Locale routing handles malformed paths. */ }
  // Bookmarks from the Ukrainian-first catalog still contain the original Cyrillic slugs.
  if (request.nextUrl.pathname.startsWith('/c/') && /\p{Script=Cyrillic}/u.test(slug) &&
    ['GET', 'HEAD'].includes(request.method)) {
    const destination = request.nextUrl.clone();
    destination.pathname = storePath('uk', path);
    return exclude(NextResponse.redirect(destination, 308), true);
  }
  const article = isInformationSlug(slug);
  // The static [slug] route also caches its 404s. They need the same policy on every hit.
  const staticDocument = path !== '/' && !path.slice(1).includes('/') && !dynamicRootPages.has(slug);
  const nonce = staticDocument ? null : Buffer.from(crypto.randomUUID()).toString('base64');
  const policy = documentPolicy(nonce);
  request.headers.set('Content-Security-Policy', policy);
  if (nonce) request.headers.set('x-store-nonce', nonce);
  else request.headers.delete('x-store-nonce');
  const response = localize(request);
  response.headers.set('Content-Security-Policy', policy);
  if (!article || !['GET', 'HEAD'].includes(request.method)) response.headers.set('Cache-Control', 'private, no-store');
  if (!mayIndex(path, !!request.nextUrl.search)) {
    const publicPage = mayIndex(path, false) || path === '/catalog' ||
      path.startsWith('/c/') || path.startsWith('/p/');
    return exclude(response, publicPage);
  }
  return response;
}

// Dotted catalog paths still need locale routing, including a missing product's 404.
export const config = {matcher: [
  '/api/:path*', '/local-catalog/:path*', '/robots.txt', '/sitemap.xml',
  '/((?!api|_next|_vercel|.*\\..*).*)', '/:entry(c|p)/:path*', '/:locale(uk|en)/:entry(c|p)/:path*'
]};
