import {checkLimit} from '@/server/limits/store';
import {rejection} from '@/server/limits/windows';
import {getDatabase} from '@/server/db';

export const dynamic = 'force-dynamic';

function unavailable() {
  return Response.json({status: 'unavailable'}, {
    status: 503, headers: {'Cache-Control': 'no-store', 'Retry-After': '5'}
  });
}

async function readiness() {
  const denied = await getDatabase().$transaction(async tx => {
    // Limit the shared counter's lock wait as well as the final read. Leave other requests alone.
    await tx.$executeRaw`SET LOCAL statement_timeout = '1000ms'`;
    const refusal = await checkLimit('health', null, tx);
    if (refusal) return refusal;
    await tx.$queryRaw`SELECT 1`;
    return null;
  }, {maxWait: 2000, timeout: 2000});
  if (denied) return rejection(denied);
  return Response.json({status: 'ok', database: 'ready'}, {headers: {'Cache-Control': 'no-store'}});
}

export async function GET() {
  // Bound the whole response even if the driver stalls during connection or cleanup.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Response>(resolve => {
    timer = setTimeout(() => resolve(unavailable()), 4500);
  });
  try {
    return await Promise.race([readiness(), deadline]);
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
  }
}
