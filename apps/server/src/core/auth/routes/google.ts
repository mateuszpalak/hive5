import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type SessionClient, sm } from '@hive/contracts';
import { isEmailAllowed, type HiveConfig } from '../../config.ts';
import { writeAudit } from '../../audit.ts';
import { badRequest, HttpError, notFound, parseRequest } from '../../errors.ts';
import { VERIFIED_EMAIL } from '../../invites.ts';
import { authPage } from '../page.ts';
import { APP_SCHEME, isAllowedNativeRedirect, safeReturnTo } from '../redirects.ts';
import { PKCE_VALUE_RE, pkceChallenge, randomToken, safeEqual, sha256Hex } from '../tokens.ts';
import { setSessionCookie, type AuthRouteKit } from './kit.ts';

const STATE_TTL_MS = 10 * 60_000;
export const OAUTH_STATE_COOKIE = 'hive_oauth_state';
const OAUTH_COOKIE_PATH = '/auth/google';

const startQuerySchema = z.object({
  client: z.enum(['web', 'desktop', 'mobile']).default('web'),
  redirect: z.string().max(500).optional(),
  challenge: z.string().regex(PKCE_VALUE_RE).optional(),
  returnTo: z.string().max(500).optional(),
  canonical: z.literal('1').optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

function bindStateToBrowser(reply: FastifyReply, config: HiveConfig, state: string): void {
  reply.setCookie(OAUTH_STATE_COOKIE, sha256Hex(state), { path: OAUTH_COOKIE_PATH, httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: STATE_TTL_MS / 1000 });
}

function isStateOfThisBrowser(req: FastifyRequest, state: string): boolean {
  return safeEqual(req.cookies[OAUTH_STATE_COOKIE] ?? '', sha256Hex(state));
}

function startOnCallbackHost(req: FastifyRequest, config: HiveConfig, returnTo: string | undefined): string | null {
  const base = new URL(config.baseUrl);
  if (req.hostname === base.hostname && `${req.protocol}:` === base.protocol) return null;
  const url = new URL(`${config.baseUrl}/auth/google/start`);
  url.searchParams.set('canonical', '1');
  if (returnTo) url.searchParams.set('returnTo', returnTo);
  return url.toString();
}

export function registerGoogleRoutes(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, strictLimit, issueSession, announceJoined } = kit;
  const { config, db, sessions, identity, invites, google, log } = deps;
  const redirectUri = `${config.baseUrl}/auth/google/callback`;

  app.get('/auth/google/start', strictLimit, async (req, reply) => {
    if (!google) throw new HttpError(503, 'google_disabled', sm('googleLoginNotConfigured'));
    const q = parseRequest(startQuerySchema, req.query);
    let redirect: string | null = null;
    if (q.client === 'web') {
      const elsewhere = q.canonical ? null : startOnCallbackHost(req, config, q.returnTo);
      if (elsewhere) return reply.redirect(elsewhere);
    } else {
      if (!q.challenge) throw badRequest(sm('pkceChallengeMissing'));
      if (!q.redirect || !isAllowedNativeRedirect(q.redirect)) {
        throw badRequest(sm('returnAddressNotAllowedAllowedHttp', { APP_SCHEME }));
      }
      redirect = q.redirect;
    }
    const state = randomToken(24);
    const codeVerifier = randomToken(48);
    const nonce = randomToken(16);
    await db`
      INSERT INTO oauth_states (state, code_verifier, nonce, client, redirect_uri, return_to, client_challenge)
      VALUES (${state}, ${codeVerifier}, ${nonce}, ${q.client}, ${redirect}, ${safeReturnTo(q.returnTo, config.baseUrl)}, ${q.challenge ?? null})`;
    if (q.client === 'web') bindStateToBrowser(reply, config, state);
    return reply.redirect(google.authorizationUrl({ state, codeChallenge: pkceChallenge(codeVerifier), nonce, redirectUri }));
  });

  app.get('/auth/google/callback', strictLimit, async (req, reply) => {
    if (!google) throw notFound();
    const q = parseRequest(callbackQuerySchema, req.query);
    const fail = (status: number, message: string, nativeRedirect?: string | null, code = 'login_failed') => {
      if (nativeRedirect) {
        const url = new URL(nativeRedirect);
        url.searchParams.set('error', code);
        return reply
          .type('text/html')
          .status(200)
          .send(authPage('Login failed', message, { redirect: url.toString() }));
      }
      return reply.type('text/html').status(status).send(authPage('Login failed', message));
    };

    if (!q.state) return fail(400, 'Missing state parameter.');
    const [st] = await db<
      { codeVerifier: string; nonce: string; client: SessionClient; redirectUri: string | null; returnTo: string; clientChallenge: string | null; createdAt: string }[]
    >`DELETE FROM oauth_states WHERE state = ${q.state}
      RETURNING code_verifier, nonce, client, redirect_uri, return_to, client_challenge, created_at`;
    if (!st || Date.now() - Date.parse(st.createdAt) > STATE_TTL_MS) {
      return fail(400, 'The login session expired. Try again.');
    }
    if (st.client === 'web' && !isStateOfThisBrowser(req, q.state)) {
      log.warn({ ip: req.ip }, 'google login rejected: the callback came from another browser than the start');
      return fail(400, 'This login was not started in this browser. Go back to Hive5 and sign in again.');
    }
    if (q.error || !q.code) return fail(400, 'Login was cancelled.', st.redirectUri, q.error ?? 'cancelled');

    let identityInfo;
    try {
      identityInfo = await google.exchangeCode({ code: q.code, codeVerifier: st.codeVerifier, redirectUri, nonce: st.nonce });
    } catch (err) {
      log.warn({ err }, 'google code exchange failed');
      return fail(502, 'Could not verify the Google login.', st.redirectUri);
    }
    if (!identityInfo.emailVerified) return fail(403, 'The Google account e-mail address is not verified.', st.redirectUri, 'unverified');
    const allowlisted = isEmailAllowed(config, identityInfo.email);
    const noAccess = () => fail(403, `The account ${identityInfo.email} has no access to this Hive5 server.`, st.redirectUri, 'not_allowed');
    if (!allowlisted && !(await invites.admitsWithoutAllowlist(identityInfo.email))) {
      log.warn({ email: identityInfo.email }, 'login rejected by allowlist');
      return noAccess();
    }

    const passwordClearedFor = await identity.clearUnverifiedPassword({ email: identityInfo.email, googleSub: identityInfo.sub });
    if (passwordClearedFor) {
      const revokedSessions = await sessions.revokeAllForUser(passwordClearedFor);
      log.warn({ userId: passwordClearedFor, revokedSessions }, 'first Google login of a password account: password cleared, sessions revoked');
    }
    const user = await identity.upsertUser({
      email: identityInfo.email,
      name: identityInfo.name,
      avatarUrl: identityInfo.picture,
      googleSub: identityInfo.sub,
    });
    const membership = await identity.ensureMembership(user.id, { allowFallback: allowlisted, invites: VERIFIED_EMAIL });
    if (!membership) {
      log.warn({ email: identityInfo.email }, 'login rejected: no org membership');
      return noAccess();
    }
    await announceJoined(membership);
    if (passwordClearedFor) {
      await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.password.cleared', data: { reason: 'google_linked' }, ip: req.ip });
    }
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: st.client, method: 'google' }, ip: req.ip });

    if (st.client === 'web') {
      const { token, session } = await issueSession(req, user.id, 'web');
      setSessionCookie(reply, config, token, session.expiresAt);
      reply.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_COOKIE_PATH });
      return reply.redirect(st.returnTo || '/');
    }
    const code = await sessions.createAuthCode(user.id, st.client, st.clientChallenge);
    const target = new URL(st.redirectUri!);
    target.searchParams.set('code', code);
    if (target.protocol === 'http:') return reply.redirect(target.toString());
    return reply.type('text/html').send(authPage('Logged in', 'You can go back to the Hive5 app. If it did not open by itself, click below.', { redirect: target.toString() }));
  });
}
