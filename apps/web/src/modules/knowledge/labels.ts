import { BookMarked, ClipboardCheck, FileText, Gavel, Lightbulb, Package, ScrollText, type LucideIcon } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import type { ScopeKind } from './types';

export const TYPE_LABEL: Record<KnowledgeDocType, string> = {
  note: 'Notatka',
  prd: 'Wymaganie produktowe (PRD)',
  adr: 'Decyzja techniczna (ADR)',
  acceptance_criteria: 'Kryteria akceptacji',
  guideline: 'Zasady',
  artifact: 'Artefakt',
  memory: 'Pamięć',
};

/** short labels for badges / tree */
export const TYPE_SHORT: Record<KnowledgeDocType, string> = {
  note: 'Notatki',
  prd: 'PRD',
  adr: 'ADR',
  acceptance_criteria: 'Kryteria akceptacji',
  guideline: 'Zasady',
  artifact: 'Artefakty',
  memory: 'Pamięć',
};

export const TYPE_ICON: Record<KnowledgeDocType, LucideIcon> = {
  note: FileText,
  prd: Lightbulb,
  adr: Gavel,
  acceptance_criteria: ClipboardCheck,
  guideline: ScrollText,
  artifact: Package,
  memory: BookMarked,
};

export const SCOPE_LABEL: Record<ScopeKind, string> = {
  org: 'Organizacja',
  project: 'Projekt',
  user: 'Prywatne',
  agent: 'Pamięć agenta',
};

const rtf = new Intl.RelativeTimeFormat('pl', { numeric: 'auto' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "5 minutes ago", "yesterday" … */
export function timeAgo(iso: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  for (const [unit, sec] of UNITS) {
    if (Math.abs(diff) >= sec) return rtf.format(Math.round(diff / sec), unit);
  }
  return 'przed chwilą';
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
}
