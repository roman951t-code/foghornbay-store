import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import {maxSearchLength} from '@/lib/catalog-query';
import {getSearchSuggestions} from '@/server/catalog/search';
import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';
import {getDatabase} from '@/server/db';
import {reportFailure} from '@/server/diagnostics/report';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const locale = params.get('locale');
  const queries = params.getAll('q');
  const headers = {'Cache-Control': 'no-store'};
  if (params.getAll('locale').length !== 1 || !hasLocale(routing.locales, locale) ||
      queries.length !== 1 || queries[0].length > maxSearchLength) return Response.json(null, {status: 400, headers});
  try {
    const denied = await checkLimit('search');
    if (denied) return rejection(denied);
    return Response.json(await getSearchSuggestions(getDatabase(), locale, queries[0]), {headers});
  } catch (error) {
    reportFailure('route', '/api/catalog/search', error);
    return Response.json(null, {status: 503, headers});
  }
}
