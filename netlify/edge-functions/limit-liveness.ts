// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: '/api/live',
  rateLimit: {windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
