import type { AgentWorkItem, AgentWorkState, Id } from '@hive/contracts';
import type { BadgeTone } from '@/ui';
import type { AgentDetails } from './types';
import { workMessages } from './work.messages';

const { t } = workMessages;

export const AT_WORK_ORDER = ['waiting', 'working', 'stuck'] as const satisfies readonly AgentWorkState[];

export interface AtWorkRow {
  item: AgentWorkItem;
  agent: AgentDetails;
}

export interface AtWorkGroup {
  state: AgentWorkState;
  rows: AtWorkRow[];
}

export function matchesAgent(agent: AgentDetails, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [agent.name, agent.role, agent.description, ...agent.traits].some((s) => s.toLowerCase().includes(q));
}

export function atWorkGroups(work: readonly AgentWorkItem[], agents: readonly AgentDetails[], query = ''): AtWorkGroup[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const q = query.trim().toLowerCase();
  const rows = work
    .flatMap((item): AtWorkRow[] => {
      const agent = byId.get(item.agentId);
      return agent && (matchesAgent(agent, q) || taskLabel(item).toLowerCase().includes(q)) ? [{ item, agent }] : [];
    })
    .sort((a, b) => Number(b.item.waitsForMe) - Number(a.item.waitsForMe) || a.item.startedAt.localeCompare(b.item.startedAt) || a.item.runId.localeCompare(b.item.runId));
  return AT_WORK_ORDER.map((state) => ({ state, rows: rows.filter((r) => r.item.state === state) })).filter((g) => g.rows.length > 0);
}

export function idleAgents(agents: readonly AgentDetails[], work: readonly AgentWorkItem[]): AgentDetails[] {
  const busy = new Set(work.map((w) => w.agentId));
  return agents.filter((a) => !busy.has(a.id));
}

export function waitingAgentCount(work: readonly AgentWorkItem[]): number {
  return new Set(work.filter((w) => w.state === 'waiting').map((w) => w.agentId)).size;
}

export function taskLabel(item: Pick<AgentWorkItem, 'title' | 'source'>): string {
  return item.title ?? t(`task.${item.source}`);
}

export function workChip({ state, reason, waitsForMe }: Pick<AgentWorkItem, 'state' | 'reason' | 'waitsForMe'>): { tone: BadgeTone; label: string } {
  if (state === 'waiting') return { tone: 'waiting', label: t(waitsForMe ? 'chip.waitingForYou' : 'chip.waiting') };
  if (state === 'working') return reason === 'queued' ? { tone: 'idle', label: t('chip.queued') } : { tone: 'working', label: t('chip.working') };
  switch (reason) {
    case 'failed':
      return { tone: 'danger', label: t('chip.failed') };
    case 'no_device':
    case 'limit':
    case 'restart':
    case 'flow_budget':
    case 'no_account':
      return { tone: 'warning', label: t(`chip.${reason}`) };
    default:
      return { tone: 'warning', label: t('chip.stuck') };
  }
}

export function payerLabel({ payer }: Pick<AgentWorkItem, 'payer'>, viewerId: Id): string {
  if (payer.userId === viewerId) return t('payer.you');
  return payer.name ? t('payer.other', { name: payer.name }) : t('payer.unknown');
}
