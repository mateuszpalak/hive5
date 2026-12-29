import { A2A_PROTOCOL_VERSION, AgentCard, type AgentSkill } from '@a2a-js/sdk';
import { DefaultAgentCardResolver } from '@a2a-js/sdk/client';
import type { A2AAgentCardSummary, Agent } from '@hive/contracts';

export const CARD_PATH = '.well-known/agent-card.json';
export const LEGACY_CARD_PATH = '.well-known/agent.json';
export const LEGACY_PROTOCOL_VERSION = '0.3';
export const SECURITY_SCHEME = 'hiveToken';

import type { AdvertisedSkill } from '@hive/contracts';
import { errorMessage } from '@hive/contracts';
export type { AdvertisedSkill };

export interface BuildCardInput {
  agent: Pick<Agent, 'slug' | 'name' | 'role' | 'description' | 'version' | 'avatar'>;
  org: { name: string };
  baseUrl: string;
  endpointUrl: string;
  skills: AdvertisedSkill[];
}

export function agentDescription(agent: Pick<Agent, 'name' | 'role' | 'description'>): string {
  const parts = [agent.role.trim(), agent.description.trim()].filter(Boolean);
  return parts.length ? parts.join(': ') : `Hive5 agent "${agent.name}"`;
}

export function buildAgentCard(input: BuildCardInput): AgentCard {
  const iconUrl = input.agent.avatar && /^https?:\/\//.test(input.agent.avatar) ? input.agent.avatar : undefined;
  return AgentCard.fromJSON({
    name: input.agent.name,
    description: agentDescription(input.agent),
    supportedInterfaces: [
      { url: input.endpointUrl, protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION },
      { url: input.endpointUrl, protocolBinding: 'JSONRPC', protocolVersion: LEGACY_PROTOCOL_VERSION },
    ],
    provider: { organization: input.org.name, url: input.baseUrl },
    version: input.agent.version || '1.0.0',
    ...(iconUrl ? { iconUrl } : {}),
    capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      [SECURITY_SCHEME]: {
        httpAuthSecurityScheme: {
          scheme: 'Bearer',
          description: 'An A2A token of this agent (Hive5: Settings → Integrations → A2A agents → Tokens). The agent acts on behalf of the token owner.',
        },
      },
    },
    securityRequirements: [{ schemes: { [SECURITY_SCHEME]: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'text/markdown'],
    skills: input.skills.map((s) => ({ id: s.id, name: s.name, description: s.description, tags: s.tags, examples: s.examples ?? [] })),
  });
}

export function cardToJson(card: AgentCard): Record<string, unknown> {
  return AgentCard.toJSON(card) as Record<string, unknown>;
}

export function cardToLegacyJson(card: AgentCard): Record<string, unknown> {
  const all = card.supportedInterfaces;
  const legacy = all.filter((i) => !i.protocolVersion || i.protocolVersion.startsWith('0.'));
  const primary = legacy[0] ?? all[0];
  if (!primary) throw new Error('agent card without interfaces');
  const securitySchemes: Record<string, unknown> = {};
  for (const [key, scheme] of Object.entries(card.securitySchemes)) {
    const s = scheme.scheme;
    if (s?.$case === 'httpAuthSecurityScheme') {
      securitySchemes[key] = {
        type: 'http',
        scheme: s.value.scheme.toLowerCase(),
        ...(s.value.description ? { description: s.value.description } : {}),
        ...(s.value.bearerFormat ? { bearerFormat: s.value.bearerFormat } : {}),
      };
    } else if (s?.$case === 'apiKeySecurityScheme') {
      securitySchemes[key] = { type: 'apiKey', in: s.value.location, name: s.value.name, ...(s.value.description ? { description: s.value.description } : {}) };
    }
  }
  return {
    protocolVersion: '0.3.0',
    name: card.name,
    description: card.description,
    url: primary.url,
    preferredTransport: primary.protocolBinding,
    ...(legacy.length > 1 ? { additionalInterfaces: legacy.slice(1).map((i) => ({ url: i.url, transport: i.protocolBinding })) } : {}),
    ...(card.provider ? { provider: { organization: card.provider.organization, url: card.provider.url } } : {}),
    version: card.version,
    ...(card.iconUrl ? { iconUrl: card.iconUrl } : {}),
    capabilities: {
      streaming: card.capabilities?.streaming ?? false,
      pushNotifications: card.capabilities?.pushNotifications ?? false,
      stateTransitionHistory: false,
    },
    ...(Object.keys(securitySchemes).length ? { securitySchemes } : {}),
    ...(card.securityRequirements.length ? { security: card.securityRequirements.map((r) => Object.fromEntries(Object.entries(r.schemes).map(([k, v]) => [k, v.list]))) } : {}),
    defaultInputModes: card.defaultInputModes,
    defaultOutputModes: card.defaultOutputModes,
    skills: card.skills.map((s) => ({ id: s.id, name: s.name, description: s.description, tags: s.tags, ...(s.examples.length ? { examples: s.examples } : {}) })),
    supportsAuthenticatedExtendedCard: false,
    supportedInterfaces: all.map((i) => ({ url: i.url, protocolBinding: i.protocolBinding, protocolVersion: i.protocolVersion })),
  };
}

export function skillId(raw: string): string {
  return (
    raw
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63) || 'skill'
  );
}

export function humanize(slug: string): string {
  const s = slug.replace(/[-_]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : slug;
}

export function normalizeCardUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) addresses are allowed');
  url.hash = '';
  if (/\.json$/i.test(url.pathname)) return url.toString();
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${CARD_PATH}`;
  return url.toString();
}

export class CardFetchError extends Error {
  readonly kind: 'unreachable' | 'auth_failed' | 'invalid_card';
  readonly final: boolean;
  constructor(kind: 'unreachable' | 'auth_failed' | 'invalid_card', message: string, final = false, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
    this.final = final;
  }
}

export function assertSameOrigin(card: AgentCard, cardUrl: string): AgentCard {
  const origin = new URL(cardUrl).origin;
  for (const i of card.supportedInterfaces) {
    let o: string;
    try {
      o = new URL(i.url, cardUrl).origin;
    } catch {
      throw new CardFetchError('invalid_card', `The agent card gives an invalid endpoint address (${i.url})`, true);
    }
    if (o !== origin)
      throw new CardFetchError('invalid_card', `The agent card points to an endpoint on a different host (${o}) than the card address (${origin}); for security reasons this is not supported`, true);
  }
  return card;
}

export async function fetchRemoteCard(cardUrl: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<{ card: AgentCard; url: string }> {
  const attempt = async (url: string): Promise<AgentCard> => {
    let res: Response;
    try {
      res = await fetchImpl(url, { headers: { 'A2A-Version': A2A_PROTOCOL_VERSION, accept: 'application/json' }, ...(signal ? { signal } : {}) });
    } catch (err) {
      throw new CardFetchError('unreachable', `Cannot connect to ${new URL(url).host}`, false, { cause: err });
    }
    if (res.status === 401 || res.status === 403) throw new CardFetchError('auth_failed', `The agent card needs authentication (HTTP ${res.status})`);
    if (!res.ok) throw new CardFetchError(res.status === 404 ? 'invalid_card' : 'unreachable', `Could not get the agent card (HTTP ${res.status})`);
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new CardFetchError('invalid_card', 'The agent card is not valid JSON');
    }
    return parseRemoteCard(raw);
  };
  try {
    return { card: assertSameOrigin(await attempt(cardUrl), cardUrl), url: cardUrl };
  } catch (err) {
    if (err instanceof CardFetchError && err.kind === 'invalid_card' && !err.final && cardUrl.endsWith(`/${CARD_PATH}`)) {
      const legacyUrl = cardUrl.slice(0, -CARD_PATH.length) + LEGACY_CARD_PATH;
      try {
        return { card: assertSameOrigin(await attempt(legacyUrl), legacyUrl), url: legacyUrl };
      } catch {
        throw err;
      }
    }
    throw err;
  }
}

const resolver = new DefaultAgentCardResolver({ legacyCompat: { enabled: true } });

export function parseRemoteCard(raw: unknown): AgentCard {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CardFetchError('invalid_card', 'The agent card is not a JSON object');
  let card: AgentCard;
  try {
    const normalized = resolver.normalizeAgentCard(raw) as unknown;
    card = AgentCard.fromJSON(isSdkCard(normalized) ? AgentCard.toJSON(normalized) : normalized);
  } catch (err) {
    throw new CardFetchError('invalid_card', `Invalid agent card: ${errorMessage(err)}`);
  }
  if (!card.name) throw new CardFetchError('invalid_card', 'The agent card has no name');
  if (!card.supportedInterfaces.length) throw new CardFetchError('invalid_card', 'The agent card gives no endpoint address');
  if (!card.supportedInterfaces.some((i) => i.protocolBinding.toUpperCase() === 'JSONRPC' || i.protocolBinding.toUpperCase() === 'HTTP+JSON')) {
    throw new CardFetchError('invalid_card', 'The agent supports neither the JSON-RPC nor the HTTP+JSON transport');
  }
  return card;
}

function isSdkCard(v: unknown): v is AgentCard {
  return typeof v === 'object' && v !== null && Array.isArray((v as AgentCard).supportedInterfaces) && Array.isArray((v as AgentCard).skills) && typeof (v as AgentCard).securitySchemes === 'object';
}

export function summarizeCard(card: AgentCard): A2AAgentCardSummary {
  const primary = card.supportedInterfaces.find((i) => i.protocolBinding.toUpperCase() === 'JSONRPC') ?? card.supportedInterfaces[0];
  const skills: A2AAgentCardSummary['skills'] = card.skills.map((s: AgentSkill) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    tags: s.tags,
    ...(s.examples.length ? { examples: s.examples } : {}),
  }));
  return {
    name: card.name,
    description: card.description,
    version: card.version,
    url: primary?.url ?? '',
    protocolVersion: primary?.protocolVersion || null,
    provider: card.provider ? { organization: card.provider.organization, ...(card.provider.url ? { url: card.provider.url } : {}) } : null,
    capabilities: { streaming: card.capabilities?.streaming ?? false, pushNotifications: card.capabilities?.pushNotifications ?? false },
    defaultInputModes: card.defaultInputModes,
    defaultOutputModes: card.defaultOutputModes,
    skills,
    iconUrl: card.iconUrl ?? null,
  };
}
