// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: ['/api/account/home', '/api/auth/get-session', '/api/auth/account-sessions'],
  rateLimit: {windowLimit: 180, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
