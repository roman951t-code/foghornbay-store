import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import {z} from 'zod';
import {getServerEnv} from '@/env/server';
import {intentMode} from '@/env/intent';
import {boundedJson, tooLarge} from '@/server/limits/body';
import {maxSearchLength, minSuggestionLength} from '@/lib/catalog-query';
import {getSearchSuggestions} from '@/server/catalog/search';
import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';
import {getCatalogDatabase} from '@/server/catalog/publication';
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
    return Response.json(await getSearchSuggestions(await getCatalogDatabase(), locale, queries[0]), {headers});
  } catch (error) {
    reportFailure('route', '/api/catalog/search', error);
    return Response.json(null, {status: 503, headers});
  }
}

const intentBody = z.strictObject({
  mode: z.enum(['fixture', 'cloudflare']),
  locale: z.enum(routing.locales),
  query: z.string().max(maxSearchLength).trim().min(minSuggestionLength)
});

export async function POST(request: Request) {
  const headers = {'Cache-Control': 'private, no-store'};
  const reject = (status: number) => Response.json(null, {status, headers});
  const mode = intentMode();
  if (!mode) return reject(404);
  if (request.headers.get('origin') !== new URL(getServerEnv().BETTER_AUTH_URL).origin) return reject(403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reject(415);
  if (new URL(request.url).search) return reject(400);
  try {
    const body = await boundedJson(request);
    if (body === tooLarge) return reject(413);
    const parsed = intentBody.safeParse(body);
    if (!parsed.success) return reject(400);
    // A stale dialog without the provider disclosure must never send a term to Cloudflare.
    if (parsed.data.mode !== mode) return reject(409);
    const denied = await checkLimit('search');
    if (denied) return rejection(denied);
    const {searchByIntent} = await import('@/server/catalog/intent/search');
    return Response.json(await searchByIntent(await getCatalogDatabase(), parsed.data.locale, parsed.data.query, mode), {headers});
  } catch (error) {
    // Avoid attaching request contents or parsing errors to diagnostics.
    return reject(error instanceof SyntaxError ? 400 : 503);
  }
}
