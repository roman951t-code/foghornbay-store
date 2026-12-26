// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: ['/api/checkout', '/api/checkout/quote'],
  rateLimit: {windowLimit: 180, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
