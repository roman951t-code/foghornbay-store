import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import {getCatalogNavigation} from '@/server/catalog/category-tree';
import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {reportFailure} from '@/server/diagnostics/report';

export async function GET(request: Request) {
  const locale = new URL(request.url).searchParams.get('locale');
  const headers = {'Cache-Control': 'no-store'};
  if (!hasLocale(routing.locales, locale)) return Response.json(null, {status: 400, headers});
  try {
    const denied = await checkLimit('tree');
    if (denied) return rejection(denied);
    return Response.json(await getCatalogNavigation(await getCatalogDatabase(), locale), {headers});
  } catch (error) {
    reportFailure('route', '/api/catalog/tree', error);
    return Response.json(null, {status: 503, headers});
  }
}
