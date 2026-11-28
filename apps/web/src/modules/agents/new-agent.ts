import type { AgentPermissionMode } from '@hive/contracts';
import type { CatalogItemDetail, DependencyView } from '../marketplace/types';
import { defaultValues } from './AgentForm';
import type { AgentFormValues } from './types';

/**
 * „Nowy agent” (PLQ-413): a first step asks how to start — from a catalog template or from scratch.
 * The step lives in the URL (`/agents/new?start=template&template=code-reviewer`), so every entry point
 * (Agents page, sidebar „+”, ⌘K, empty states) lands on the same chooser and the browser back button
 * walks the steps.
 */
export interface NewAgentSearch {
  start?: 'template' | 'blank';
  /** catalog slug of the chosen agent template */
  template?: string;
  /** the full form („Wszystkie ustawienia”) instead of the two-step dialog */
  full?: true;
}

export type NewAgentStep = 'choose' | 'gallery' | 'template' | 'blank';

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function validateNewAgentSearch(search: Record<string, unknown>): NewAgentSearch {
  const start = search['start'] === 'template' || search['start'] === 'blank' ? search['start'] : undefined;
  const template = typeof search['template'] === 'string' && SLUG.test(search['template']) ? search['template'] : undefined;
  const full = search['full'] === true || search['full'] === 1 || search['full'] === '1' || search['full'] === 'true' ? ({ full: true } as const) : {};
  if (template) return { start: 'template', template, ...full };
  return start ? { start, ...full } : { ...full };
}

// ---- „Wszystkie ustawienia”: the dialog hands what was typed to the full form ---------------------

let fullFormDraft: { template: string | null; values: AgentFormValues } | null = null;

export function stashFullFormDraft(template: string | null, values: AgentFormValues): void {
  fullFormDraft = { template, values };
}

/** The dialog's values for this template (null = blank agent), once. */
export function takeFullFormDraft(template: string | null): AgentFormValues | null {
  const d = fullFormDraft;
  fullFormDraft = null;
  return d && d.template === template ? d.values : null;
}

export function newAgentStep(search: NewAgentSearch): NewAgentStep {
  if (search.template) return 'template';
  if (search.start === 'template') return 'gallery';
  if (search.start === 'blank') return 'blank';
  return 'choose';
}

/** Where „Wstecz” goes from each step. */
export function previousSearch(step: NewAgentStep): NewAgentSearch | null {
  switch (step) {
    case 'choose':
      return null;
    case 'gallery':
    case 'blank':
      return {};
    case 'template':
      return { start: 'template' };
  }
}

export function searchFor(step: Exclude<NewAgentStep, 'template'>): NewAgentSearch;
export function searchFor(step: 'template', slug: string): NewAgentSearch;
export function searchFor(step: NewAgentStep, slug?: string): NewAgentSearch {
  if (step === 'template') return { start: 'template', template: slug! };
  if (step === 'gallery') return { start: 'template' };
  if (step === 'blank') return { start: 'blank' };
  return {};
}

/** The `agent` section of an agent manifest, as far as the form needs it. */
export interface AgentTemplateFields {
  role: string;
  persona: string;
  instructions: string;
  model: string | null;
  provider: string | null;
  permissions: AgentPermissionMode | null;
  skills: string[];
  apps: string[];
  avatar: string | null;
  traits: string[];
}

const PERMISSION_MODES: readonly AgentPermissionMode[] = ['read_only', 'ask_first', 'full'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

export function templateFields(item: Pick<CatalogItemDetail, 'manifest' | 'content' | 'icon'>): AgentTemplateFields {
  const raw = item.manifest['agent'];
  const a = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const permissions = PERMISSION_MODES.find((p) => p === a['permissions']) ?? null;
  return {
    role: str(a['role']),
    persona: str(a['persona']),
    // the server inlines instructionsFile into `agent.instructions`; the entry file is the fallback
    instructions: str(a['instructions']) || item.content || '',
    model: str(a['model']) || null,
    provider: str(a['provider']) || null,
    permissions,
    skills: strList(a['skills']),
    apps: strList(a['apps']),
    avatar: str(a['avatar']) || item.icon || null,
    traits: strList(a['traits']),
  };
}

/** Form values pre-filled from a template; everything the template does not set keeps the blank-form default. */
export function valuesFromTemplate(item: Pick<CatalogItemDetail, 'name' | 'description' | 'manifest' | 'content' | 'icon'>): AgentFormValues {
  const t = templateFields(item);
  const base = defaultValues();
  return {
    ...base,
    name: item.name,
    avatar: t.avatar ?? base.avatar,
    role: t.role,
    description: item.description,
    persona: t.persona,
    traits: t.traits,
    instructions: t.instructions,
    model: t.model ?? base.model,
    provider: t.provider ?? base.provider,
    skills: t.skills,
    apps: t.apps,
    permissions: t.permissions ?? base.permissions,
  };
}

/** Dependencies of a template that are not installed in the org yet (and can be). */
export function missingDependencies(deps: DependencyView[]): DependencyView[] {
  return deps.filter((d) => d.installedVersion === null && d.available);
}
