import { BookMarked, ClipboardCheck, FileText, Gavel, Lightbulb, Package, ScrollText, type LucideIcon } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import { formatDateParts, formatRelative, lazyRecord } from '@/shell';
import type { ScopeKind } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

const DOC_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact', 'memory'] as const satisfies readonly KnowledgeDocType[];

export const TYPE_LABEL: Readonly<Record<KnowledgeDocType, string>> = lazyRecord(DOC_TYPES, (k) => t(`type.${k}`));

/** short labels for badges / tree */
export const TYPE_SHORT: Readonly<Record<KnowledgeDocType, string>> = lazyRecord(DOC_TYPES, (k) => t(`typeShort.${k}`));

export const TYPE_ICON: Record<KnowledgeDocType, LucideIcon> = {
  note: FileText,
  prd: Lightbulb,
  adr: Gavel,
  acceptance_criteria: ClipboardCheck,
  guideline: ScrollText,
  artifact: Package,
  memory: BookMarked,
};

export const SCOPE_LABEL: Readonly<Record<ScopeKind, string>> = lazyRecord(['org', 'project', 'user', 'agent'], (k) => t(`scope.${k}`));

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
    if (Math.abs(diff) >= sec) return formatRelative(Math.round(diff / sec), unit);
  }
  return t('justNow');
}

export function formatDateTime(iso: string): string {
  return formatDateParts(iso, { dateStyle: 'medium', timeStyle: 'short' });
}
