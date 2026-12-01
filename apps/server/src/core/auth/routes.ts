import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PASSWORD_MIN_LENGTH,
  SESSION_COOKIE,
  authExchangeBodySchema,
  devLoginBodySchema,
  passwordLoginBodySchema,
  setupAdminBodySchema,
  type AuthConfigResponse,
  type AuthTokenResponse,
  type SessionClient,
  type SetupStatusResponse,
  type User,
  sm,
} from '@hive/contracts';
import { isEmailAllowed, type HiveConfig } from '../config.ts';
import type { Db } from '../db.ts';
import { badRequest, HttpError, notFound, unauthorized } from '../errors.ts';
import type { EventBus } from '../bus.ts';
import type { EnsuredMembership, Identity } from '../identity.ts';
import type { OrgInvites } from '../invites.ts';
import type { Logger } from '../logger.ts';
import type { WsHub } from '../ws.ts';
import { writeAudit } from '../audit.ts';
import type { GoogleOAuth } from './google.ts';
import { hashPassword, isPasswordLongEnough, verifyAgainstDummy, verifyPassword } from './passwords.ts';
import type { SessionStore } from './sessions.ts';
import type { SetupToken } from './setup.ts';
import { PKCE_VALUE_RE, pkceChallenge, randomToken } from './tokens.ts';

export const APP_SCHEME = 'hive5';
const STATE_TTL_MS = 10 * 60_000;

/** Allowed redirect targets for native clients: hive5://… deep link or a loopback http listener. */
export function isAllowedNativeRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol === `${APP_SCHEME}:`) return true;
  if (url.protocol !== 'http:' || !url.port) return false;
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/**
 * Only same-site relative paths for browser returns. Control characters are rejected outright
 * (browsers strip tab/newline, so "/\t/evil.example" would become "//evil.example"), and the value
 * must resolve to the server's own origin.
 */
export function safeReturnTo(value: unknown, baseUrl = 'http://hive.invalid'): string {
  if (typeof value !== 'string' || value.length > 500) return '/';
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\x00-\x1f\x7f]/.test(value) || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  let url: URL;
  try {
    const base = new URL(baseUrl);
    url = new URL(value, base);
    if (url.origin !== base.origin) return '/';
  } catch {
    return '/';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

const startQuerySchema = z.object({
  client: z.enum(['web', 'desktop', 'mobile']).default('web'),
  redirect: z.string().max(500).optional(),
  challenge: z.string().regex(PKCE_VALUE_RE).optional(),
  returnTo: z.string().max(500).optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Minimal standalone page (shown in the system browser during desktop login, or on errors). */
export function authPage(title: string, message: string, opts: { redirect?: string } = {}): string {
  const redirect = opts.redirect ? escapeHtml(opts.redirect) : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Hive5</title>
<style>
:root{color-scheme:light dark;--bg:#f8fafc;--fg:#0f172a;--muted:#64748b;--card:#fff;--accent:#f59e0b}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f17;--fg:#e2e8f0;--muted:#94a3b8;--card:#131a26}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;padding:16px}
.card{max-width:420px;width:100%;background:var(--card);border-radius:16px;padding:32px;box-shadow:0 10px 30px rgba(0,0,0,.12);text-align:center}
h1{font-size:1.25rem;margin:0 0 8px} p{color:var(--muted);margin:0 0 16px}
a.btn{display:inline-block;background:var(--accent);color:#1a1200;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600}
.logo{font-size:2rem;margin-bottom:8px}
</style>${redirect ? `<meta http-equiv="refresh" content="0;url=${redirect}">` : ''}</head>
<body><main class="card"><div class="logo">🐝</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
${redirect ? `<a class="btn" href="${redirect}">Open the Hive5 app</a>` : '<a class="btn" href="/">Back to Hive5</a>'}</main></body></html>`;
}

export interface AuthRoutesDeps {
  config: HiveConfig;
  db: Db;
  sessions: SessionStore;
  identity: Identity;
  /** PLQ-477: a valid invite (or a membership from one) lets an e-mail in without an allowlist entry */
  invites: OrgInvites;
  bus: EventBus;
  /** refreshes the org ids cached on a user's open WebSocket connections after they join an org */
  hub: Pick<WsHub, 'refreshUser'>;
  google: GoogleOAuth | null;
  /** PLQ-523 (D50): guards the first-admin setup while the server has no users */
  setupToken: SetupToken;
  log: Logger;
  version: string;
}

/** PLQ-523: attempts per IP and minute on the setup and password endpoints (also in tests) */
export const CREDENTIAL_RATE_LIMIT = 10;

export function setSessionCookie(reply: FastifyReply, config: HiveConfig, token: string, expiresAt: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    expires: new Date(expiresAt),
  });
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): Promise<void> {
  const { config, db, sessions, identity, invites, bus, hub, google, setupToken, log } = deps;
  const redirectUri = `${config.baseUrl}/auth/google/callback`;
  // brute-force protection for login endpoints (off in tests, which log in many users quickly)
  const strictLimit = config.env === 'test' ? {} : { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  // PLQ-523: password guessing and setup attempts are limited everywhere, tests included
  const credentialLimit = { config: { rateLimit: { max: CREDENTIAL_RATE_LIMIT, timeWindow: '1 minute' } } };

  const issueSession = async (req: FastifyRequest, userId: string, client: SessionClient) => sessions.create(userId, { client, userAgent: req.headers['user-agent'] ?? '', ip: req.ip });

  /** new memberships (accepted invites, allowlist join) reach the org like any other new member */
  const announceJoined = async (membership: EnsuredMembership) => {
    if (membership.joined.length > 0) await hub.refreshUser(membership.joined[0]!.userId);
    for (const member of membership.joined) {
      await bus.emit('org.member.added', { member }, { audience: { org: member.orgId } });
      await bus.emit('org.invites.changed', { orgId: member.orgId }, { audience: { org: member.orgId } });
    }
  };

  const toTokenResponse = (token: string, expiresAt: string, user: User): AuthTokenResponse => ({ token, expiresAt, user });

  app.get('/auth/config', async (): Promise<AuthConfigResponse> => ({
    google: Boolean(google),
    devLogin: config.allowDevLogin,
    password: await identity.passwordLoginAvailable(),
    version: deps.version,
  }));

  // ---- PLQ-523 (D50): first-run setup and password login ----------------------------------------

  /** setup is open while the token is active and no account exists (a first Google or dev login also closes it) */
  const setupPending = async (): Promise<boolean> => {
    if (!setupToken.active) return false;
    if (await identity.hasUsers()) {
      setupToken.revoke();
      return false;
    }
    return true;
  };

  app.get('/api/setup', async (): Promise<SetupStatusResponse> => ({ needsSetup: await setupPending() }));

  app.post('/api/setup/admin', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    const body = setupAdminBodySchema.parse(req.body ?? {});
    const alreadySetUp = () => new HttpError(409, 'already_set_up', sm('serverAlreadySetUp'));
    if (!(await setupPending())) throw alreadySetUp();
    if (!setupToken.matches(body.token)) {
      log.warn({ ip: req.ip }, 'first-admin setup rejected: invalid setup token');
      throw new HttpError(403, 'invalid_setup_token', sm('setupTokenInvalid'));
    }
    if (!isPasswordLongEnough(body.password)) throw new HttpError(400, 'weak_password', sm('passwordTooShort', { min: PASSWORD_MIN_LENGTH }));
    const created = await identity.createFirstAdmin({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password) });
    // either way an account exists now: the token never works again
    setupToken.revoke();
    if (!created) throw alreadySetUp();
    const { user, membership } = created;
    log.info({ userId: user.id, orgId: membership.org.id }, 'first admin created');
    await announceJoined(membership);
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.setup', data: { client: body.client }, ip: req.ip });
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'password' }, ip: req.ip });
    const { token, session } = await issueSession(req, user.id, body.client);
    if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
    return toTokenResponse(token, session.expiresAt, user);
  });

  /**
   * Only accounts with a password can use it (today: the first admin). It never creates an
   * account, and org access follows the same rules as any login: an existing membership or a
   * pending invite (PLQ-477, D41); the allowlist fallback does not apply.
   */
  app.post('/api/auth/password', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    const body = passwordLoginBodySchema.parse(req.body ?? {});
    const credentials = await identity.passwordCredentials(body.email);
    const ok = credentials ? await verifyPassword(body.password, credentials.passwordHash) : await verifyAgainstDummy(body.password);
    if (!credentials || !ok) {
      log.warn({ ip: req.ip }, 'password login rejected');
      throw new HttpError(401, 'invalid_credentials', sm('invalidEmailOrPassword'));
    }
    const membership = await identity.ensureMembership(credentials.userId, { allowFallback: false });
    if (!membership) {
      log.warn({ userId: credentials.userId }, 'password login rejected: no org membership');
      throw new HttpError(403, 'forbidden', sm('accountNoAccessHive5Server', { email: body.email }));
    }
    await announceJoined(membership);
    await identity.touchLogin(credentials.userId);
    const user = await identity.getUser(credentials.userId);
    if (!user) throw unauthorized();
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'password' }, ip: req.ip });
    const { token, session } = await issueSession(req, user.id, body.client);
    if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
    return toTokenResponse(token, session.expiresAt, user);
  });

  app.get('/auth/google/start', strictLimit, async (req, reply) => {
    if (!google) throw new HttpError(503, 'google_disabled', sm('googleLoginNotConfigured'));
    const q = startQuerySchema.parse(req.query);
    let redirect: string | null = null;
    if (q.client !== 'web') {
      // codes for native clients travel through hive5:// (any local app can register it) or a
      // loopback port: without a PKCE challenge an interceptor could redeem them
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
    return reply.redirect(google.authorizationUrl({ state, codeChallenge: pkceChallenge(codeVerifier), nonce, redirectUri }));
  });

  app.get('/auth/google/callback', strictLimit, async (req, reply) => {
    if (!google) throw notFound();
    const q = callbackQuerySchema.parse(req.query);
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

    const user = await identity.upsertUser({
      email: identityInfo.email,
      name: identityInfo.name,
      avatarUrl: identityInfo.picture,
      googleSub: identityInfo.sub,
    });
    const membership = await identity.ensureMembership(user.id, { allowFallback: allowlisted });
    if (!membership) {
      log.warn({ email: identityInfo.email }, 'login rejected: no org membership');
      return noAccess();
    }
    await announceJoined(membership);
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: st.client, method: 'google' }, ip: req.ip });

    if (st.client === 'web') {
      const { token, session } = await issueSession(req, user.id, 'web');
      setSessionCookie(reply, config, token, session.expiresAt);
      return reply.redirect(st.returnTo || '/');
    }
    const code = await sessions.createAuthCode(user.id, st.client, st.clientChallenge);
    const target = new URL(st.redirectUri!);
    target.searchParams.set('code', code);
    if (target.protocol === 'http:') return reply.redirect(target.toString());
    return reply.type('text/html').send(authPage('Logged in', 'You can go back to the Hive5 app. If it did not open by itself, click below.', { redirect: target.toString() }));
  });

  app.post('/auth/exchange', strictLimit, async (req): Promise<AuthTokenResponse> => {
    const body = authExchangeBodySchema.parse(req.body);
    const consumed = await sessions.consumeAuthCode(body.code, body.verifier);
    if (!consumed) throw unauthorized(sm('loginCodeInvalidExpired'));
    const user = await identity.getUser(consumed.userId);
    if (!user) throw unauthorized();
    const { token, session } = await issueSession(req, user.id, consumed.client);
    return toTokenResponse(token, session.expiresAt, user);
  });

  if (config.allowDevLogin) {
    if (config.isProd) log.warn('ALLOW_DEV_LOGIN=1 in production: anyone can sign in with any e-mail');
    app.post('/auth/dev-login', strictLimit, async (req, reply): Promise<AuthTokenResponse> => {
      const body = devLoginBodySchema.parse(req.body ?? {});
      const user = await identity.upsertUser({ email: body.email, ...(body.name ? { name: body.name } : {}) });
      const membership = await identity.ensureMembership(user.id, { allowFallback: true });
      if (!membership) throw new HttpError(403, 'forbidden', sm('accountNoAccessHive5Server', { email: user.email }));
      await announceJoined(membership);
      await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'dev' }, ip: req.ip });
      const { token, session } = await issueSession(req, user.id, body.client);
      if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
      return toTokenResponse(token, session.expiresAt, user);
    });
  }

  app.post('/auth/logout', async (req, reply) => {
    if (req.user) await sessions.revoke(req.user.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
