import { A2A_PROTOCOL_VERSION, AgentCard, type AgentSkill } from '@a2a-js/sdk';
import { DefaultAgentCardResolver } from '@a2a-js/sdk/client';
import type { A2AAgentCardSummary, Agent } from '@hive/contracts';

/** Card path relative to an agent's base URL (A2A §8.2 well-known URI). */
export const CARD_PATH = '.well-known/agent-card.json';
/** v0.2/v0.3-era card path still served by some agents. */
export const LEGACY_CARD_PATH = '.well-known/agent.json';
/** v0.3 protocol version Hive5 advertises next to v1.0 (same JSON-RPC endpoint, `A2A-Version` header). */
export const LEGACY_PROTOCOL_VERSION = '0.3';
/** name of the security scheme in Hive5's cards */
export const SECURITY_SCHEME = 'hiveToken';

import type { AdvertisedSkill } from '@hive/contracts';
export type { AdvertisedSkill };

// ---------------------------------------------------------------------------------------------
// server side — cards of published Hive5 agents
// ---------------------------------------------------------------------------------------------

export interface BuildCardInput {
  agent: Pick<Agent, 'slug' | 'name' | 'role' | 'description' | 'version' | 'avatar'>;
  org: { name: string };
  baseUrl: string;
  /** JSON-RPC endpoint (also the base the card path is relative to) */
  endpointUrl: string;
  skills: AdvertisedSkill[];
}

export function agentDescription(agent: Pick<Agent, 'name' | 'role' | 'description'>): string {
  const parts = [agent.role.trim(), agent.description.trim()].filter(Boolean);
  return parts.length ? parts.join(' — ') : `Agent Hive5 „${agent.name}”`;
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
          description: 'Osobisty token API Hive5 (Ustawienia → Tokeny API). Agent działa w imieniu właściciela tokenu.',
        },
      },
    },
    securityRequirements: [{ schemes: { [SECURITY_SCHEME]: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'text/markdown'],
    skills: input.skills.map((s) => ({ id: s.id, name: s.name, description: s.description, tags: s.tags, examples: s.examples ?? [] })),
  });
}

/** v1.0 card JSON (protobuf JSON mapping). */
export function cardToJson(card: AgentCard): Record<string, unknown> {
  return AgentCard.toJSON(card) as Record<string, unknown>;
}

/**
 * v0.3 card JSON (served when the client does not ask for `A2A-Version: 1.0`). Mirrors the
 * SDK's internal `toCompatAgentCard(card, { embedV1Interfaces: true })`, which is not exported:
 * the v0.3 shape plus `supportedInterfaces`, so v1.0 clients still find the v1.0 interface.
 */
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
    ...(card.securityRequirements.length
      ? { security: card.securityRequirements.map((r) => Object.fromEntries(Object.entries(r.schemes).map(([k, v]) => [k, v.list]))) }
      : {}),
    defaultInputModes: card.defaultInputModes,
    defaultOutputModes: card.defaultOutputModes,
    skills: card.skills.map((s) => ({ id: s.id, name: s.name, description: s.description, tags: s.tags, ...(s.examples.length ? { examples: s.examples } : {}) })),
    supportsAuthenticatedExtendedCard: false,
    supportedInterfaces: all.map((i) => ({ url: i.url, protocolBinding: i.protocolBinding, protocolVersion: i.protocolVersion })),
  };
}

/** Skill id: lowercase slug. */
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

// ---------------------------------------------------------------------------------------------
// client side — cards of remote agents
// ---------------------------------------------------------------------------------------------

/**
 * Card URL to fetch: a URL ending in `.json` is used as is, anything else is an agent base URL
 * and gets `/.well-known/agent-card.json` appended. Throws on non-http(s) URLs.
 */
export function normalizeCardUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Dozwolone są tylko adresy http(s)');
  url.hash = '';
  if (/\.json$/i.test(url.pathname)) return url.toString();
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${CARD_PATH}`;
  return url.toString();
}

export class CardFetchError extends Error {
  readonly kind: 'unreachable' | 'auth_failed' | 'invalid_card';
  /** no fallback (e.g. the legacy card path) is tried */
  readonly final: boolean;
  constructor(kind: 'unreachable' | 'auth_failed' | 'invalid_card', message: string, final = false) {
    super(message);
    this.kind = kind;
    this.final = final;
  }
}

/**
 * Every interface of a remote card must live on the card URL's origin: the card is controlled by
 * the remote party, and Hive5's requests (with the stored credentials) go to those URLs.
 */
export function assertSameOrigin(card: AgentCard, cardUrl: string): AgentCard {
  const origin = new URL(cardUrl).origin;
  for (const i of card.supportedInterfaces) {
    let o: string;
    try {
      o = new URL(i.url, cardUrl).origin;
    } catch {
      throw new CardFetchError('invalid_card', `Karta agenta podaje niepoprawny adres endpointu (${i.url})`, true);
    }
    if (o !== origin) throw new CardFetchError('invalid_card', `Karta agenta wskazuje endpoint na innym hoście (${o}) niż adres karty (${origin}) — ze względów bezpieczeństwa nie jest obsługiwana`, true);
  }
  return card;
}

/**
 * Fetch and normalise a remote agent card (v1.0, or v0.3 translated by the SDK compat layer).
 * Falls back to the legacy `/.well-known/agent.json` when `agent-card.json` is missing.
 */
export async function fetchRemoteCard(cardUrl: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<{ card: AgentCard; url: string }> {
  const attempt = async (url: string): Promise<AgentCard> => {
    let res: Response;
    try {
      res = await fetchImpl(url, { headers: { 'A2A-Version': A2A_PROTOCOL_VERSION, accept: 'application/json' }, ...(signal ? { signal } : {}) });
    } catch (err) {
      throw new CardFetchError('unreachable', `Nie można połączyć się z ${new URL(url).host}: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new CardFetchError('auth_failed', `Karta agenta wymaga uwierzytelnienia (HTTP ${res.status})`);
    if (!res.ok) throw new CardFetchError(res.status === 404 ? 'invalid_card' : 'unreachable', `Nie udało się pobrać karty agenta (HTTP ${res.status})`);
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new CardFetchError('invalid_card', 'Karta agenta nie jest poprawnym JSON-em');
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

/** Raw card JSON (any supported version) → SDK AgentCard; throws CardFetchError('invalid_card'). */
export function parseRemoteCard(raw: unknown): AgentCard {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CardFetchError('invalid_card', 'Karta agenta nie jest obiektem JSON');
  let card: AgentCard;
  try {
    const normalized = resolver.normalizeAgentCard(raw) as unknown;
    // a plain v1 JSON card (no proto-shaped security) comes back untouched: parse it
    card = AgentCard.fromJSON(isSdkCard(normalized) ? AgentCard.toJSON(normalized) : normalized);
  } catch (err) {
    throw new CardFetchError('invalid_card', `Niepoprawna karta agenta: ${(err as Error).message}`);
  }
  if (!card.name) throw new CardFetchError('invalid_card', 'Karta agenta nie ma nazwy');
  if (!card.supportedInterfaces.length) throw new CardFetchError('invalid_card', 'Karta agenta nie podaje adresu endpointu');
  if (!card.supportedInterfaces.some((i) => i.protocolBinding.toUpperCase() === 'JSONRPC' || i.protocolBinding.toUpperCase() === 'HTTP+JSON')) {
    throw new CardFetchError('invalid_card', 'Agent nie obsługuje transportu JSON-RPC ani HTTP+JSON');
  }
  return card;
}

function isSdkCard(v: unknown): v is AgentCard {
  // SDK-normalised cards carry protobuf-style `$case` unions and always have arrays set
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
