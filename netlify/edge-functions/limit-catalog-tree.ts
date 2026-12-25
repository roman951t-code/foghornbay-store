// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: '/api/catalog/tree',
  rateLimit: {windowLimit: 45, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
