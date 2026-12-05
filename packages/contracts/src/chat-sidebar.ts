import { z } from 'zod';
import type { Actor, Id, IsoDate, UserSettings } from './domain.ts';

/**
 * D71: what the chat sidebar needs beyond the channel list itself: the one-line preview of the
 * newest message of each conversation and the agents a person pinned to the top of the sidebar.
 */

// ---- last message preview ---------------------------------------------------------------------

/** The newest top-level message of a conversation, as the sidebar shows it (GET /api/chat/channels). */
export interface ChatLastMessage {
  id: Id;
  author: Actor;
  /** plain text, one line, at most CHAT_PREVIEW_MAX characters (an ellipsis when cut) */
  text: string;
  /** attachments of the message (a message may be only files) */
  attachments: number;
  createdAt: IsoDate;
}

/** characters of the preview line; the sidebar truncates further to its width */
export const CHAT_PREVIEW_MAX = 120;

const MENTION = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

/**
 * Markdown (and chat mention markup) → one line of plain text for previews: search results,
 * snippets, quotes, the sidebar. Works on fragments too (a search headline may cut a `**bold**` in
 * half), so stray emphasis markers are dropped rather than matched in pairs.
 */
export function markdownToPlain(text: string): string {
  return text
    .replace(/<\/?mark>/g, '')
    .replace(MENTION, '@$1')
    .replace(/```[^\n]*\n?/g, ' ') // code fences
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → text
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '') // headings, quotes, list markers
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ') // horizontal rules
    .replace(/\*{1,3}|~~|`+/g, '') // emphasis / strike / code markers
    .replace(/(^|[^\p{L}\p{N}])_{1,3}(?=\S)|(?<=\S)_{1,3}(?=[^\p{L}\p{N}]|$)/gu, '$1') // _emphasis_ (not snake_case)
    .replace(/\s+/g, ' ')
    .trim();
}

/** A message body as the sidebar preview line: plain text, cut at `max` characters with "…". */
export function chatPreviewText(body: string, max: number = CHAT_PREVIEW_MAX): string {
  const plain = markdownToPlain(body);
  const chars = Array.from(plain);
  if (chars.length <= max) return plain;
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

// ---- pinned agents ------------------------------------------------------------------------------

/** how many agents one person can pin per org (three rows of three tiles) */
export const MAX_PINNED_AGENTS = 9;

/** `UserSettings.pinnedAgents`: org id → agent ids in the order they show; validated on every write */
export const pinnedAgentsSchema = z.record(z.uuid(), z.array(z.uuid()).max(MAX_PINNED_AGENTS));

/** The agents this person pinned in `orgId`, in order (a missing or malformed value reads as none). */
export function pinnedAgentsOf(settings: Pick<UserSettings, 'pinnedAgents'> | null | undefined, orgId: Id): Id[] {
  const list = settings?.pinnedAgents?.[orgId];
  return Array.isArray(list) ? list.filter((id): id is Id => typeof id === 'string') : [];
}

/**
 * The settings patch that pins (appends) or unpins `agentId` in `orgId`; other orgs stay as they
 * are. Pinning beyond MAX_PINNED_AGENTS drops the oldest pin.
 */
export function pinAgentPatch(settings: Pick<UserSettings, 'pinnedAgents'> | null | undefined, orgId: Id, agentId: Id, pin: boolean): { pinnedAgents: Record<Id, Id[]> } {
  const current = pinnedAgentsOf(settings, orgId).filter((id) => id !== agentId);
  const next = pin ? [...current, agentId].slice(-MAX_PINNED_AGENTS) : current;
  const all: Record<Id, Id[]> = {};
  for (const [org, ids] of Object.entries(settings?.pinnedAgents ?? {})) if (Array.isArray(ids)) all[org] = ids;
  if (next.length) all[orgId] = next;
  else delete all[orgId];
  return { pinnedAgents: all };
}
