import { Bot, Cpu, LayoutTemplate, Plug, ScrollText, Sparkles, Workflow, Zap, type LucideIcon } from 'lucide-react';
import { CHANNEL_TEMPLATE_TYPES, type ChannelTemplateType } from '@hive/contracts';
import { formatDateParts, formatNumber, lazyRecord } from '@/shell';
import { marketplaceMessages } from './messages';
import type { CatalogItemView, PlanStepView, CatalogKind } from './types';

const { t } = marketplaceMessages;

export const KIND_ORDER: CatalogKind[] = ['agent', 'skill', 'app', 'workflow', 'automation', 'channel-template', 'guideline', 'provider'];

function kindMeta(kind: CatalogKind, icon: LucideIcon): { readonly label: string; readonly plural: string; readonly icon: LucideIcon; readonly description: string } {
  return {
    get label() {
      return t(`kind.${kind}`);
    },
    get plural() {
      return t(`kind.${kind}.plural`);
    },
    icon,
    get description() {
      return t(`kind.${kind}.description`);
    },
  };
}

export const KIND_META: Record<CatalogKind, { readonly label: string; readonly plural: string; readonly icon: LucideIcon; readonly description: string }> = {
  agent: kindMeta('agent', Bot),
  skill: kindMeta('skill', Sparkles),
  app: kindMeta('app', Plug),
  workflow: kindMeta('workflow', Workflow),
  automation: kindMeta('automation', Zap),
  guideline: kindMeta('guideline', ScrollText),
  provider: kindMeta('provider', Cpu),
  'channel-template': kindMeta('channel-template', LayoutTemplate),
};

export const TEMPLATE_TYPE_LABEL: Readonly<Record<ChannelTemplateType, string>> = lazyRecord(CHANNEL_TEMPLATE_TYPES, (k) => t(`templateType.${k}`));

export const EDITABLE_KINDS = ['skill', 'guideline', 'channel-template'] as const;
export type EditableKind = (typeof EDITABLE_KINDS)[number];

export function isEditableKind(kind: string): kind is EditableKind {
  return (EDITABLE_KINDS as readonly string[]).includes(kind);
}

export function isCatalogKind(kind: string): kind is CatalogKind {
  return (KIND_ORDER as string[]).includes(kind);
}

export function isEmojiIcon(icon: string | null | undefined): icon is string {
  return !!icon && /\p{Extended_Pictographic}/u.test(icon);
}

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
  if (size < 1024 * 1024) return `${formatNumber(size / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
  return `${formatNumber(size / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatDateParts(d, { day: 'numeric', month: 'long', year: 'numeric' });
}

export function filterItems(items: CatalogItemView[], query: string): CatalogItemView[] {
  const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').toLowerCase();
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter((i) => {
    const hay = norm([i.name, i.slug, i.description, i.category, ...i.tags].join(' '));
    return terms.every((term) => hay.includes(term));
  });
}

export function planSummary(steps: PlanStepView[]): { install: PlanStepView[]; update: PlanStepView[]; keep: PlanStepView[] } {
  return {
    install: steps.filter((s) => s.action === 'install'),
    update: steps.filter((s) => s.action === 'update'),
    keep: steps.filter((s) => s.action === 'keep'),
  };
}

export function pluralElements(n: number): string {
  return t('elements', { count: n });
}

export const skillTemplate = () => t('template.skill');

export const guidelineTemplate = () => t('template.guideline');

export const channelTemplateCanvas = () => t('template.canvas', { name: '{{name}}', owner: '{{owner}}', date: '{{date}}' });
