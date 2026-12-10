import type { Id, ProviderLimits, TeamSettings } from '@hive/contracts';
import type { ServerMessage } from '../../../sdk.ts';
import { sm } from '../../../sdk.ts';

export function chatLink(channelId: Id, conversationId: Id | null): string {
  return conversationId ? `/chat/${channelId}?c=${conversationId}` : `/chat/${channelId}`;
}

export const PROVIDER = 'claude';

export const windowOf = (limits: ProviderLimits | null, id: string) => {
  const w = limits?.windows.find((x) => x.id === id);
  return w ? { usedPercent: w.usedPercent, resetsAt: w.resetsAt } : null;
};

export function availableOf(limits: ProviderLimits | null): number | null {
  const used = windowOf(limits, 'five_hour')?.usedPercent;
  return typeof used === 'number' ? Math.max(0, Math.round(100 - used)) : null;
}

export function limitsVisible(settings: TeamSettings, viewerId: Id, userId: Id): boolean {
  if (viewerId === userId) return true;
  if (settings.visibility === 'org') return true;
  return settings.visibility === 'selected' && settings.selectedUserIds.includes(viewerId);
}

export function autoAccepts(settings: TeamSettings, requesterId: Id, limits: ProviderLimits | null): boolean {
  if (!settings.acceptsRequests || !settings.autoAcceptFrom.includes(requesterId)) return false;
  if (settings.autoAcceptMinFree5h === null) return true;
  const free = availableOf(limits);
  return free !== null && free >= settings.autoAcceptMinFree5h;
}

export function handoffRequestMessage(h: { title: string; agent: string | null; scope: string | null; url: string }, sent = false): ServerMessage {
  const { title, url } = h;
  if (h.agent && h.scope) return sm(sent ? 'notice.handoffSentAgentScope' : 'notice.handoffRequestAgentScope', { title, agent: h.agent, scope: h.scope, url });
  if (h.agent) return sm(sent ? 'notice.handoffSentAgent' : 'notice.handoffRequestAgent', { title, agent: h.agent, url });
  if (h.scope) return sm(sent ? 'notice.handoffSentScope' : 'notice.handoffRequestScope', { title, scope: h.scope, url });
  return sm(sent ? 'notice.handoffSent' : 'notice.handoffRequest', { title, url });
}
