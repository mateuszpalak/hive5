import { useSyncExternalStore } from 'react';

/**
 * U7 — a team template: several catalog agents created at once, through the same two-step dialog as a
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
    name: 'Zespół produktowy',
    description: 'Od pomysłu do wdrożenia: rozpoznanie, plan, implementacja, testy i recenzja kodu.',
    agents: ['product-discovery', 'tech-planner', 'implementer', 'qa-tester', 'code-reviewer'],
  },
  {
    id: 'maintenance',
    name: 'Zespół utrzymania',
    description: 'Zgłoszenia błędów, poprawki z recenzją i codzienne podsumowanie dla zespołu.',
    agents: ['bug-triager', 'implementer', 'code-reviewer', 'team-digest'],
  },
];

/** Teams whose every member is in the catalog. */
export function availableTeams(catalogSlugs: readonly string[]): TeamTemplate[] {
  const have = new Set(catalogSlugs);
  return TEAM_TEMPLATES.filter((t) => t.agents.every((s) => have.has(s)));
}

export function teamTemplate(id: string | undefined): TeamTemplate | null {
  return TEAM_TEMPLATES.find((t) => t.id === id) ?? null;
}

// ---- the dialog's request (one dialog serves every entry point) ----------------------------------

export type NewAgentRequest = { template?: string; team?: string; start?: 'blank' };

let request: NewAgentRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Open „Nowy agent” anywhere: at the gallery, at one template or team, or at a blank agent. */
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
