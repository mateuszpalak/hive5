import { AgentCard } from '@a2a-js/sdk';
import { ClientFactory, ClientFactoryOptions, DefaultAgentCardResolver, JsonRpcTransportFactory, RestTransportFactory, type Client } from '@a2a-js/sdk/client';
import type { SecretBox } from '../../sdk.ts';
import type { StoredAuth } from './repo.ts';

export function authHeaders(auth: StoredAuth, box: SecretBox): Record<string, string> {
  if (auth.kind === 'none' || !auth.secret) return {};
  const secret = box.decrypt(auth.secret);
  if (auth.kind === 'bearer') return { authorization: `Bearer ${secret}` };
  return { [auth.headerName]: secret };
}

export function withHeaders(fetchImpl: typeof fetch, extra: Record<string, string>): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [k, v] of Object.entries(extra)) if (!headers.has(k)) headers.set(k, v);
    if (!headers.has('user-agent')) headers.set('user-agent', 'Hive-A2A/1.0');
    return fetchImpl(input, { ...init, headers });
  };
}

export async function createRemoteClient(cardJson: Record<string, unknown>, fetchImpl: typeof fetch): Promise<Client> {
  const card = AgentCard.fromJSON(cardJson);
  const factory = new ClientFactory(
    ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
      transports: [new JsonRpcTransportFactory({ fetchImpl, legacyCompat: { enabled: true } }), new RestTransportFactory({ fetchImpl, legacyCompat: { enabled: true } })],
      preferredTransports: ['JSONRPC', 'HTTP+JSON'],
      cardResolver: new DefaultAgentCardResolver({ fetchImpl, legacyCompat: { enabled: true } }),
    }),
  );
  return factory.createFromAgentCard(card);
}
