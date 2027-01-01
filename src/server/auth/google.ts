import 'server-only';
import {internalEmail} from '@/server/auth/contact';
import type {BetterAuthPlugin} from 'better-auth';
import {authorizationCodeRequest, verifyJwsAccessToken} from '@better-auth/core/oauth2';

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const keyEndpoint = 'https://www.googleapis.com/oauth2/v3/certs';

async function googleKeys() {
  const response = await fetch(keyEndpoint, {redirect: 'error', signal: AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('Google signing keys unavailable.');
  return response.json();
}

// Keep Better Auth's state, PKCE, account mapping and session handling. Bound the two Google
// requests and verify the signed profile before the built-in mapper can initialize a customer.
export function hostedGoogle(clientId: string, clientSecret: string) {
  return {
    id: 'store-google-redirect',
    init(context) {
      const google = context.socialProviders.find(provider => provider.id === 'google');
      if (!google) throw new Error('Google sign-in is required.');
      const authorize = google.createAuthorizationURL;
      const profile = google.getUserInfo;
      google.issuer = 'https://accounts.google.com';
      google.requiresIdTokenNonce = true;
      google.createAuthorizationURL = async input => {
        if (!input.idTokenNonce) throw new Error('Missing sign-in nonce.');
        const url = await authorize(input);
        url.searchParams.set('nonce', input.idTokenNonce);
        return url;
      };
      google.validateAuthorizationCode = async ({code, codeVerifier, redirectURI}) => {
        if (!codeVerifier) return null;
        const {body, headers} = await authorizationCodeRequest({
          code, codeVerifier, redirectURI, options: {clientId, clientSecret}, tokenEndpoint
        });
        const response = await fetch(tokenEndpoint, {method: 'POST', body, headers,
          signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store'});
        if (!response.ok) return null;
        const data = await response.json();
        // The store has no use for delegated access or refresh tokens.
        return typeof data?.id_token === 'string' ? {idToken: data.id_token} : null;
      };
      google.getUserInfo = async ({idToken, expectedIdTokenNonce}) => {
        if (!idToken || !expectedIdTokenNonce) return null;
        try {
          const claims = await verifyJwsAccessToken(idToken, {
            jwksFetch: googleKeys, jwksCacheKey: google,
            verifyOptions: {issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: clientId,
              algorithms: ['RS256'], maxTokenAge: '1h', requiredClaims: ['iss', 'aud', 'sub', 'iat', 'exp']}
          });
          if (claims.nonce !== expectedIdTokenNonce || (claims.azp !== undefined && claims.azp !== clientId) ||
              typeof claims.sub !== 'string' || !claims.sub.trim() || claims.email_verified !== true ||
              typeof claims.email !== 'string' || !claims.email.trim() || internalEmail(claims.email)) return null;
          return await profile({idToken});
        } catch {
          // Surface a recoverable sign-in failure without disclosing Google claims or tokens.
          return null;
        }
      };
    }
  } satisfies BetterAuthPlugin;
}
