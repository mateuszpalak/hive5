import { useSyncExternalStore } from 'react';
import type { AgentDetails } from '@hive/contracts';
import { agentsMessages } from './messages';

/**
 * U7. A team template: several catalog agents created at once, through the same two-step dialog as a
 * single agent (U6). Every member gets its own setup checklist; the dialog opens the first one's DM.
 */
export interface TeamTemplate {
  id: string;
  name: string;
  description: string;
  /** catalog agent slugs, in the order of the work */
  agents: string[];
}

export const TEAM_TEMPLATES: readonly TeamTemplate[] = [
  {
    id: 'product',
    get name() {
      return agentsMessages.t('team.product');
    },
    get description() {
      return agentsMessages.t('team.productDescription');
    },
    agents: ['product-discovery', 'tech-planner', 'implementer', 'qa-tester', 'code-reviewer'],
  },
  {
    id: 'maintenance',
    get name() {
      return agentsMessages.t('team.maintenance');
    },
    get description() {
      return agentsMessages.t('team.maintenanceDescription');
    },
    agents: ['bug-triager', 'implementer', 'code-reviewer', 'team-digest'],
  },
];

/** Teams whose every member is in the catalog. */
export function availableTeams(catalogSlugs: readonly string[]): TeamTemplate[] {
  const have = new Set(catalogSlugs);
  return TEAM_TEMPLATES.filter((t) => t.agents.every((s) => have.has(s)));
}

/**
 * PLQ-629: the agent the team already has from catalog template `slug`, if any. Agents from the dialog
 * remember the template (`sourceSlug`); older ones and marketplace installs share its slug. Whether the
 * marketplace *package* is installed does not tell this (the dialog makes agents without installing it).
 */
export function agentFromTemplate<A extends Pick<AgentDetails, 'id' | 'slug' | 'sourceSlug' | 'source'>>(agents: readonly A[], slug: string): A | null {
  const matches = agents.filter((a) => a.sourceSlug === slug || a.slug === slug);
  return matches.find((a) => a.source === 'marketplace') ?? matches[0] ?? null;
}

export function teamTemplate(id: string | undefined): TeamTemplate | null {
  return TEAM_TEMPLATES.find((t) => t.id === id) ?? null;
}

export type NewAgentRequest = { template?: string; team?: string; start?: 'blank' };

let request: NewAgentRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Open "New agent" anywhere: at the gallery, at one template or team, or at a blank agent. */
export function openNewAgent(req: NewAgentRequest = {}): void {
  request = { ...req };
  emit();
}

export function closeNewAgent(): void {
  request = null;
  emit();
}

export function useNewAgentRequest(): NewAgentRequest | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => request,
    () => null,
  );
}
