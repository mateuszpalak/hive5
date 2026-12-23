import { createRemoteAgentBodySchema, type Id, type RemoteAgentTask } from '@hive/contracts';
import type { z } from 'zod';
import { badRequest, isAllowedPrivateHost, slugify, type ModuleContext, sm } from '../../../sdk.ts';
import { authHeaders, withHeaders } from '../client.ts';
import * as repo from '../repo.ts';
import type { SecretBox } from '../../../sdk.ts';

export interface RemoteAgentsOptions {
  fetch: () => typeof fetch;
  allowedPrivateHosts?: readonly string[];
  box: SecretBox;
  taskTimeoutMs?: number;
  pollMinMs?: number;
  pollMaxMs?: number;
}

type AuthInput = z.output<typeof createRemoteAgentBodySchema>['auth'];

export type RemoteDeps = ReturnType<typeof createRemoteDeps>;

export function createRemoteDeps(ctx: ModuleContext, opts: RemoteAgentsOptions) {
  const running = new Map<Id, AbortController>();
  const timeoutMs = opts.taskTimeoutMs ?? 30 * 60_000;
  const pollMin = opts.pollMinMs ?? 1000;
  const pollMax = opts.pollMaxMs ?? 10_000;

  const emitAgent = async (agent: repo.StoredRemoteAgent, change: 'created' | 'updated' | 'deleted') => {
    await ctx.bus.emit('a2a.remote_agent.changed', { remoteAgent: repo.toPublic(agent), change }, { audience: { org: agent.orgId } });
  };
  const emitTask = async (task: RemoteAgentTask) => {
    await ctx.bus.emit('a2a.task.updated', { task }, { audience: { users: [task.actingUserId] } });
  };

  const storeAuth = (input: AuthInput, previous?: repo.StoredAuth): repo.StoredAuth => {
    switch (input.kind) {
      case 'none':
        return { kind: 'none' };
      case 'bearer': {
        const secret = input.token ? opts.box.encrypt(input.token) : previous?.kind === 'bearer' ? previous.secret : undefined;
        return secret ? { kind: 'bearer', secret } : { kind: 'bearer' };
      }
      case 'api_key': {
        const secret = input.key ? opts.box.encrypt(input.key) : previous?.kind === 'api_key' ? previous.secret : undefined;
        return secret ? { kind: 'api_key', headerName: input.headerName, secret } : { kind: 'api_key', headerName: input.headerName };
      }
    }
  };

  const assertCredentialTransport = (auth: { kind: repo.StoredAuth['kind'] }, cardUrl: string): void => {
    const url = new URL(cardUrl);
    if (auth.kind !== 'none' && url.protocol !== 'https:' && !isAllowedPrivateHost(url, opts.allowedPrivateHosts)) throw badRequest('A remote agent with a token or an API key needs an https address');
  };

  const fetchFor = (auth: repo.StoredAuth, cardUrl: string, probe?: { authStatus: number | null }): typeof fetch => {
    assertCredentialTransport(auth, cardUrl);
    let headers: Record<string, string>;
    try {
      headers = authHeaders(auth, opts.box);
    } catch {
      throw badRequest(sm('cannotReadSavedSecretRemoteAgent'));
    }
    const origin = new URL(cardUrl).origin;
    const base = opts.fetch();
    const withAuth = withHeaders(base, headers);
    const plain = withHeaders(base, {});
    const authed: typeof fetch = (input, init) => (new URL(input instanceof Request ? input.url : String(input)).origin === origin ? withAuth : plain)(input, init);
    if (!probe) return authed;
    return async (input, init) => {
      const res = await authed(input, init);
      if (res.status === 401 || res.status === 403) probe.authStatus = res.status;
      return res;
    };
  };

  const uniqueSlug = async (orgId: Id, base: string): Promise<string> => {
    const root = (slugify(base) || 'agent').slice(0, 56);
    let slug = root;
    for (let i = 2; await repo.slugTaken(ctx.db, orgId, slug); i++) slug = `${root}-${i}`;
    return slug;
  };

  const assertAdmin = (userId: Id, orgId: Id) => ctx.auth.assertOrgRole(userId, orgId, 'admin');

  return { ctx, running, timeoutMs, pollMin, pollMax, emitAgent, emitTask, storeAuth, assertCredentialTransport, fetchFor, uniqueSlug, assertAdmin };
}
