import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import {comparisonCatalog} from '@/server/catalog/comparison';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const locale = params.get('locale');
  const headers = {'Cache-Control': 'private, no-store'};
  if (params.size !== 1 || !hasLocale(routing.locales, locale)) return Response.json(null, {status: 400, headers});
  try {
    const denied = await checkLimit('compare');
    if (denied) return rejection(denied);
    return Response.json(await comparisonCatalog(await getCatalogDatabase(), locale), {headers});
  } catch {
    return Response.json(null, {status: 503, headers});
  }
}
