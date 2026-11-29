import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SESSION_COOKIE,
  authExchangeBodySchema,
  devLoginBodySchema,
  type AuthConfigResponse,
  type AuthTokenResponse,
  type SessionClient,
  type User,
} from '@hive/contracts';
import { isEmailAllowed, type HiveConfig } from '../config.ts';
import type { Db } from '../db.ts';
import { badRequest, HttpError, notFound, unauthorized } from '../errors.ts';
import type { Identity } from '../identity.ts';
import type { Logger } from '../logger.ts';
import { writeAudit } from '../audit.ts';
import type { GoogleOAuth } from './google.ts';
import type { SessionStore } from './sessions.ts';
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
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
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
${redirect ? `<a class="btn" href="${redirect}">Otwórz aplikację Hive5</a>` : '<a class="btn" href="/">Wróć do Hive5</a>'}</main></body></html>`;
}

export interface AuthRoutesDeps {
  config: HiveConfig;
  db: Db;
  sessions: SessionStore;
  identity: Identity;
  google: GoogleOAuth | null;
  log: Logger;
  version: string;
}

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
  const { config, db, sessions, identity, google, log } = deps;
  const redirectUri = `${config.baseUrl}/auth/google/callback`;
  // brute-force protection for login endpoints (off in tests, which log in many users quickly)
  const strictLimit = config.env === 'test' ? {} : { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  const issueSession = async (req: FastifyRequest, userId: string, client: SessionClient) =>
    sessions.create(userId, { client, userAgent: req.headers['user-agent'] ?? '', ip: req.ip });

  const toTokenResponse = (token: string, expiresAt: string, user: User): AuthTokenResponse => ({ token, expiresAt, user });

  app.get('/auth/config', async (): Promise<AuthConfigResponse> => ({
    google: Boolean(google),
    devLogin: config.allowDevLogin,
    version: deps.version,
  }));

  app.get('/auth/google/start', strictLimit, async (req, reply) => {
    if (!google) throw new HttpError(503, 'google_disabled', 'Logowanie Google nie jest skonfigurowane');
    const q = startQuerySchema.parse(req.query);
    let redirect: string | null = null;
    if (q.client !== 'web') {
      // codes for native clients travel through hive5:// (any local app can register it) or a
      // loopback port: without a PKCE challenge an interceptor could redeem them
      if (!q.challenge) throw badRequest('Brak parametru challenge (PKCE) — zaktualizuj aplikację Hive5');
      if (!q.redirect || !isAllowedNativeRedirect(q.redirect)) {
        throw badRequest(`Niedozwolony adres powrotu (dozwolone: ${APP_SCHEME}://… lub http://127.0.0.1:<port>)`);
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
        return reply.type('text/html').status(200).send(authPage('Logowanie nieudane', message, { redirect: url.toString() }));
      }
      return reply.type('text/html').status(status).send(authPage('Logowanie nieudane', message));
    };

    if (!q.state) return fail(400, 'Brak parametru state.');
    const [st] = await db<
      { codeVerifier: string; nonce: string; client: SessionClient; redirectUri: string | null; returnTo: string; clientChallenge: string | null; createdAt: string }[]
    >`DELETE FROM oauth_states WHERE state = ${q.state}
      RETURNING code_verifier, nonce, client, redirect_uri, return_to, client_challenge, created_at`;
    if (!st || Date.now() - Date.parse(st.createdAt) > STATE_TTL_MS) {
      return fail(400, 'Sesja logowania wygasła. Spróbuj ponownie.');
    }
    if (q.error || !q.code) return fail(400, 'Logowanie zostało anulowane.', st.redirectUri, q.error ?? 'cancelled');

    let identityInfo;
    try {
      identityInfo = await google.exchangeCode({ code: q.code, codeVerifier: st.codeVerifier, redirectUri, nonce: st.nonce });
    } catch (err) {
      log.warn({ err }, 'google code exchange failed');
      return fail(502, 'Nie udało się zweryfikować logowania Google.', st.redirectUri);
    }
    if (!identityInfo.emailVerified) return fail(403, 'Adres e-mail konta Google nie jest zweryfikowany.', st.redirectUri, 'unverified');
    if (!isEmailAllowed(config, identityInfo.email)) {
      log.warn({ email: identityInfo.email }, 'login rejected by allowlist');
      return fail(403, `Konto ${identityInfo.email} nie ma dostępu do tego serwera Hive5.`, st.redirectUri, 'not_allowed');
    }

    const user = await identity.upsertUser({
      email: identityInfo.email,
      name: identityInfo.name,
      avatarUrl: identityInfo.picture,
      googleSub: identityInfo.sub,
    });
    const membership = await identity.ensureMembership(user.id);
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
    return reply
      .type('text/html')
      .send(authPage('Zalogowano', 'Możesz wrócić do aplikacji Hive5. Jeśli nie otworzyła się sama, kliknij poniżej.', { redirect: target.toString() }));
  });

  app.post('/auth/exchange', strictLimit, async (req): Promise<AuthTokenResponse> => {
    const body = authExchangeBodySchema.parse(req.body);
    const consumed = await sessions.consumeAuthCode(body.code, body.verifier);
    if (!consumed) throw unauthorized('Kod logowania jest nieprawidłowy lub wygasł');
    const user = await identity.getUser(consumed.userId);
    if (!user) throw unauthorized();
    const { token, session } = await issueSession(req, user.id, consumed.client);
    return toTokenResponse(token, session.expiresAt, user);
  });

  if (config.allowDevLogin) {
    if (config.isProd) log.warn('ALLOW_DEV_LOGIN=1 in production — anyone can sign in with any e-mail');
    app.post('/auth/dev-login', strictLimit, async (req, reply): Promise<AuthTokenResponse> => {
      const body = devLoginBodySchema.parse(req.body ?? {});
      const user = await identity.upsertUser({ email: body.email, ...(body.name ? { name: body.name } : {}) });
      const membership = await identity.ensureMembership(user.id);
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
