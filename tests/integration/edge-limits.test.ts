import {describe, expect, it} from 'vitest';
import * as search from '../../netlify/edge-functions/limit-catalog-search';
import * as tree from '../../netlify/edge-functions/limit-catalog-tree';
import * as readiness from '../../netlify/edge-functions/limit-readiness';
import * as liveness from '../../netlify/edge-functions/limit-liveness';
import * as session from '../../netlify/edge-functions/limit-session-reads';
import * as checkout from '../../netlify/edge-functions/limit-checkout';
import * as signIn from '../../netlify/edge-functions/limit-sign-in';

describe('Netlify admission before Next.js', () => {
  it.each([
    [search, 150, ['/api/catalog/search']],
    [tree, 45, ['/api/catalog/tree']],
    [readiness, 45, ['/api/health']],
    [liveness, 60, ['/api/live']],
    [session, 180, ['/api/account/home', '/api/auth/get-session', '/api/auth/account-sessions']],
    [checkout, 180, ['/api/checkout', '/api/checkout/quote']],
    [signIn, 60, ['/api/auth/sign-in/*', '/api/auth/sign-up/email', '/api/auth/email-otp/*',
      '/api/auth/demo/*', '/api/auth/profile/*']]
  ] as const)('uses a one-minute IP and domain rule and falls through for %j', (edge, limit, paths) => {
    expect([edge.config.path].flat()).toEqual(paths);
    expect(edge.config.rateLimit).toEqual({windowLimit: limit, windowSize: 60, aggregateBy: ['ip', 'domain']});
    expect(edge.default()).toBeUndefined();
  });
});
