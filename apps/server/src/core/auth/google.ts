import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
  /** hosted domain for Google Workspace accounts */
  hd: string | null;
}

export interface GoogleOAuth {
  authorizationUrl(params: { state: string; codeChallenge: string; nonce: string; redirectUri: string }): string;
  /** Exchange the authorization code and verify the returned id_token. */
  exchangeCode(params: { code: string; codeVerifier: string; redirectUri: string; nonce: string }): Promise<GoogleIdentity>;
}

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export class GoogleAuthError extends Error {
  override name = 'GoogleAuthError';
}

export function createGoogleOAuth(opts: {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  jwks?: JWTVerifyGetKey;
  tokenUrl?: string;
}): GoogleOAuth {
  const doFetch = opts.fetch ?? fetch;
  const jwks = opts.jwks ?? createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
  const tokenUrl = opts.tokenUrl ?? GOOGLE_TOKEN_URL;

  return {
    authorizationUrl({ state, codeChallenge, nonce, redirectUri }) {
      const url = new URL(GOOGLE_AUTH_URL);
      url.search = new URLSearchParams({
        client_id: opts.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
        access_type: 'online',
      }).toString();
      return url.toString();
    },

    async exchangeCode({ code, codeVerifier, redirectUri, nonce }) {
      const res = await doFetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          code,
          client_id: opts.clientId,
          client_secret: opts.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string; error_description?: string };
      if (!res.ok || !body.id_token) {
        throw new GoogleAuthError(`Google token exchange failed: ${body.error ?? res.status} ${body.error_description ?? ''}`.trim());
      }
      const { payload } = await jwtVerify(body.id_token, jwks, {
        issuer: GOOGLE_ISSUERS,
        audience: opts.clientId,
        clockTolerance: 60,
      });
      if (payload['nonce'] !== nonce) throw new GoogleAuthError('id_token nonce mismatch');
      const email = typeof payload['email'] === 'string' ? payload['email'] : '';
      if (!payload.sub || !email) throw new GoogleAuthError('id_token without sub/email');
      return {
        sub: payload.sub,
        email: email.toLowerCase(),
        emailVerified: payload['email_verified'] === true || payload['email_verified'] === 'true',
        name: typeof payload['name'] === 'string' ? payload['name'] : email.split('@')[0]!,
        picture: typeof payload['picture'] === 'string' ? payload['picture'] : null,
        hd: typeof payload['hd'] === 'string' ? payload['hd'] : null,
      };
    },
  };
}
