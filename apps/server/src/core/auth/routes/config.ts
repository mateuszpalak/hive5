import type { FastifyInstance } from 'fastify';
import type { AuthConfigResponse } from '@hive/contracts';
import type { AuthRouteKit } from './kit.ts';

export function registerAuthConfigRoute(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps } = kit;
  const { config, identity, google } = deps;

  app.get('/auth/config', async (): Promise<AuthConfigResponse> => {
    const password = config.passwordAuth && (await identity.hasUsers());
    return { google: Boolean(google), devLogin: config.allowDevLogin, password, signup: config.passwordAuth, version: deps.version };
  });
}
