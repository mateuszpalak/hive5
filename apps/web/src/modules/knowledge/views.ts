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

export function knowledgeViews(): (NavView & { id: KnowledgeSection })[] {
  return SECTION_PATHS.map(([id, to]) => ({ id, label: knowledgeMessages.t(`section.${id}`), to }));
}
