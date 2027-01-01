// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: '/api/auth/(sign-in/.*|sign-up/email|email-otp/.*|demo/.*|profile/.*)',
  rateLimit: {windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
