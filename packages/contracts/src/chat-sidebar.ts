import { z } from 'zod';
import type { Actor } from './identity.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { UserSettings } from './user-settings.ts';

export interface ChatLastMessage {
  id: Id;
  author: Actor;
  text: string;
  attachments: number;
  createdAt: IsoDate;
}

export const CHAT_PREVIEW_MAX = 120;

const MENTION = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

export function markdownToPlain(text: string): string {
  return text
    .replace(/<\/?mark>/g, '')
    .replace(MENTION, '@$1')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^ {0,3}(?:\+{3}|>{3})(?:[ \t]+|$)/gm, '')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/\*{1,3}|~~|`+/g, '')
    .replace(/(^|[^\p{L}\p{N}])_{1,3}(?=\S)|(?<=\S)_{1,3}(?=[^\p{L}\p{N}]|$)/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function chatPreviewText(body: string, max: number = CHAT_PREVIEW_MAX): string {
  const plain = markdownToPlain(body);
  const chars = Array.from(plain);
  if (chars.length <= max) return plain;
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

export const MAX_PINNED_AGENTS = 9;

export const pinnedAgentsSchema = z.record(z.uuid(), z.array(z.uuid()).max(MAX_PINNED_AGENTS));

export function pinnedAgentsOf(settings: Pick<UserSettings, 'pinnedAgents'> | null | undefined, orgId: Id): Id[] {
  const list = settings?.pinnedAgents?.[orgId];
  return Array.isArray(list) ? list.filter((id): id is Id => typeof id === 'string') : [];
}

export function pinAgentPatch(settings: Pick<UserSettings, 'pinnedAgents'> | null | undefined, orgId: Id, agentId: Id, pin: boolean): { pinnedAgents: Record<Id, Id[]> } {
  const current = pinnedAgentsOf(settings, orgId).filter((id) => id !== agentId);
  const next = pin ? [...current, agentId].slice(-MAX_PINNED_AGENTS) : current;
  const all: Record<Id, Id[]> = {};
  for (const [org, ids] of Object.entries(settings?.pinnedAgents ?? {})) if (Array.isArray(ids)) all[org] = ids;
  if (next.length) all[orgId] = next;
  else delete all[orgId];
  return { pinnedAgents: all };
}
