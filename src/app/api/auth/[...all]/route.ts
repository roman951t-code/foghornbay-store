import {toNextJsHandler} from 'better-auth/next-js';
import {getAuth} from '@/server/auth';
import {reportFailure} from '@/server/diagnostics/report';

export const {GET, POST} = toNextJsHandler(async request => {
  const response = await getAuth().handler(request);
  if (response.status >= 500) reportFailure('route', '/api/auth/[...all]');
  return response;
});
