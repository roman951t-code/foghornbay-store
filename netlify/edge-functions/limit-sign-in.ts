// Netlify applies the rule before invoking the function. Continue to the Next.js handler.
export default () => undefined;

export const config = {
  path: [
    '/api/auth/sign-in/*',
    '/api/auth/sign-up/email',
    '/api/auth/email-otp/*',
    '/api/auth/demo/*',
    '/api/auth/profile/*'
  ],
  rateLimit: {windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain']}
};
