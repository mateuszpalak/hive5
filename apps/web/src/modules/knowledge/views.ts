import { Brain, Code2, Plug, ScrollText, type LucideIcon } from 'lucide-react';
import type { NavView } from '@/shell';
import { knowledgeMessages } from './messages';

export type KnowledgeSection = 'docs' | 'code' | 'memory' | 'rules' | 'mcp';

const SECTION_PATHS: readonly (readonly [KnowledgeSection, string])[] = [
  ['docs', '/knowledge'],
  ['code', '/knowledge/code'],
  ['memory', '/knowledge/memory'],
  ['rules', '/knowledge/rules'],
  ['mcp', '/knowledge/mcp'],
];

const MORE_ICON: Readonly<Record<Exclude<KnowledgeSection, 'docs'>, LucideIcon>> = { code: Code2, memory: Brain, rules: ScrollText, mcp: Plug };

export function knowledgeViews(): (NavView & { id: KnowledgeSection })[] {
  return SECTION_PATHS.map(([id, to]) => ({ id, label: knowledgeMessages.t(`section.${id}`), to }));
}

export function knowledgePanelViews(): NavView[] {
  const group = knowledgeMessages.t('more');
  return knowledgeViews().flatMap((v) => (v.id === 'docs' ? [] : [{ ...v, group, icon: MORE_ICON[v.id] }]));
}
