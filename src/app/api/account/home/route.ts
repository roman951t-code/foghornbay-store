import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import {readPersonalHome} from '@/server/account/personal-home';
import {readStoreAuth} from '@/server/auth/store-session';
import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {reportFailure} from '@/server/diagnostics/report';

export const dynamic = 'force-dynamic';
const headers = {'Cache-Control': 'private, no-store', Vary: 'Cookie'};

export async function GET(request: Request) {
  const locale = new URL(request.url).searchParams.get('locale');
  if (!hasLocale(routing.locales, locale)) return new Response(null, {status: 400, headers});
  try {
    const {session} = await readStoreAuth();
    if (session.status === 'unavailable') return new Response(null, {status: 503, headers});
    if (session.status !== 'authenticated') return new Response(null, {status: 401, headers});
    if (session.user.id !== request.headers.get('x-store-owner')) return new Response(null, {status: 409, headers});
    const denied = await checkLimit('home', session.user.id);
    if (denied) {
      const response = rejection(denied);
      response.headers.set('Vary', headers.Vary);
      return response;
    }
    const home = await readPersonalHome(await getCatalogDatabase(), session.user.id, locale);
    return Response.json(home, {headers});
  } catch (error) {
    reportFailure('route', '/api/account/home', error);
    return new Response(null, {status: 503, headers});
  }
}
