import type { FastifyInstance } from 'fastify';
import { registerAuthConfigRoute } from './routes/config.ts';
import { registerGoogleRoutes } from './routes/google.ts';
import { createAuthRouteKit, type AuthRoutesDeps } from './routes/kit.ts';
import { registerChangePasswordRoutes } from './routes/change-password.ts';
import { registerPasswordLoginRoute } from './routes/password.ts';
import { registerSessionRoutes } from './routes/session.ts';
import { registerSetupRoutes } from './routes/setup.ts';

export { authPage } from './page.ts';
export { APP_SCHEME, isAllowedNativeRedirect, safeReturnTo } from './redirects.ts';
export { CREDENTIAL_RATE_LIMIT, setSessionCookie, type AuthRoutesDeps } from './routes/kit.ts';

export async function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): Promise<void> {
  const kit = createAuthRouteKit(deps);
  registerAuthConfigRoute(app, kit);
  registerSetupRoutes(app, kit);
  registerPasswordLoginRoute(app, kit);
  registerChangePasswordRoutes(app, kit);
  registerGoogleRoutes(app, kit);
  registerSessionRoutes(app, kit);
}
