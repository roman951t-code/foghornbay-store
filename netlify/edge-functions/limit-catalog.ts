// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: '/api/catalog/(search|tree)',
  rateLimit: {windowLimit: 150, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
