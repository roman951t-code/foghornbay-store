// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  // One URLPattern keeps browsing within a single Free rule. Match the home
  // page, both locales, categories, products and the three public catalog APIs.
  path: '/((?:api/catalog/(?:search|tree|compare)|en|uk|(?:(?:en|uk)/)?(?:catalog|c/.+|p/.+))?/?)',
  rateLimit: {windowLimit: 150, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
