import { Bot, Cpu, LayoutTemplate, Plug, ScrollText, Sparkles, Workflow, Zap, type LucideIcon } from 'lucide-react';
import type { CatalogItemView, PlanStepView, CatalogKind } from './types';

export const KIND_ORDER: CatalogKind[] = ['agent', 'skill', 'app', 'workflow', 'automation', 'channel-template', 'guideline', 'provider'];

export const KIND_META: Record<CatalogKind, { label: string; plural: string; icon: LucideIcon; description: string }> = {
  agent: { label: 'Agent', plural: 'Agenci', icon: Bot, description: 'Gotowi członkowie zespołu z rolą, skillami i aplikacjami.' },
  skill: { label: 'Skill', plural: 'Skille', icon: Sparkles, description: 'Procedury i wiedza, po które agenci sięgają w trakcie pracy.' },
  app: { label: 'Aplikacja', plural: 'Aplikacje', icon: Plug, description: 'Integracje z GitHubem, Linearem, Sentry i innymi.' },
  workflow: { label: 'Workflow', plural: 'Workflow', icon: Workflow, description: 'Procesy z bramkami akceptacji — od wymagań po deploy.' },
  automation: { label: 'Automatyzacja', plural: 'Automatyzacje', icon: Zap, description: 'Rutyny uruchamiane harmonogramem, webhookiem lub zdarzeniem.' },
  guideline: { label: 'Zasady', plural: 'Zasady', icon: ScrollText, description: 'Standardy kodu i pracy wstrzykiwane do instrukcji agentów.' },
  provider: { label: 'Provider', plural: 'Providerzy', icon: Cpu, description: 'Modele AI, na których działają agenci.' },
  'channel-template': {
    label: 'Szablon kanału',
    plural: 'Szablony kanałów',
    icon: LayoutTemplate,
    description: 'Gotowe kanały: dokument startowy, agenci, przypięte workflow i czas życia, np. dla incydentu albo sprintu.',
  },
};

/** Kinds that have a create-your-own editor in this iteration. */
export const EDITABLE_KINDS = ['skill', 'guideline', 'channel-template'] as const;
export type EditableKind = (typeof EDITABLE_KINDS)[number];

export function isEditableKind(kind: string): kind is EditableKind {
  return (EDITABLE_KINDS as readonly string[]).includes(kind);
}

export function isCatalogKind(kind: string): kind is CatalogKind {
  return (KIND_ORDER as string[]).includes(kind);
}

/** Emoji icons are rendered as text; anything else (e.g. "github") falls back to the kind icon. */
export function isEmojiIcon(icon: string | null | undefined): icon is string {
  return !!icon && /\p{Extended_Pictographic}/u.test(icon);
}

/** Mirrors the server slugify for previews (lowercase ascii, dashes). */
export function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[łŁ]/g, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Client-side filter used for instant search while the server query is in flight. */
export function filterItems(items: CatalogItemView[], query: string): CatalogItemView[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').toLowerCase();
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter((i) => {
    const hay = norm([i.name, i.slug, i.description, i.category, ...i.tags].join(' '));
    return terms.every((t) => hay.includes(t));
  });
}

export function planSummary(steps: PlanStepView[]): { install: PlanStepView[]; update: PlanStepView[]; keep: PlanStepView[] } {
  return {
    install: steps.filter((s) => s.action === 'install'),
    update: steps.filter((s) => s.action === 'update'),
    keep: steps.filter((s) => s.action === 'keep'),
  };
}

/** Polish plural of "item": "1 element" / "2 elementy" / "5 elementów" */
export function pluralElements(n: number): string {
  if (n === 1) return '1 element';
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} elementy`;
  return `${n} elementów`;
}

export const SKILL_TEMPLATE = `# Nazwa skilla

Krótko: po co jest ten skill i jaki daje wynik.

## Kiedy używać
- …

## Procedura
1. …
2. …

## Format wyniku
…
`;

export const GUIDELINE_TEMPLATE = `# Zasady: …

## Styl
- …

## Błędy i bezpieczeństwo
- …

## Testy
- …
`;

export const CHANNEL_TEMPLATE_CANVAS = `# {{name}}

**Prowadzi:** {{owner}} · **Od:** {{date}}

## Cel

…

## Ustalenia

-

## Zadania

- [ ]
`;
