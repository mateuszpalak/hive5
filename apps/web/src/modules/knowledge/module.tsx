import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { BookOpen, Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { knowledgeMessages } from './messages';
import { KnowledgeRealtime } from './KnowledgeRealtime';
import { KnowledgePagesSection, KnowledgeTreeSection } from './Sidebar';
import { DocDetailsSection, isDocPath } from './DocDetails';
import { SemanticSettingsPanel } from './SemanticSettingsPanel';

/** Wiedza — "second brain" of the org (PLAN §10). */
export default defineWebModule({
  id: 'knowledge',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/knowledge', component: lazyRouteComponent(() => import('./DocsPage'), 'DocsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/new', component: lazyRouteComponent(() => import('./DocEditorPage'), 'DocEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/doc/$docId', component: lazyRouteComponent(() => import('./DocPage'), 'DocPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/doc/$docId/edit', component: lazyRouteComponent(() => import('./DocEditorPage'), 'DocEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/code', component: lazyRouteComponent(() => import('./CodePage'), 'CodePage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/memory', component: lazyRouteComponent(() => import('./MemoryPage'), 'MemoryPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/rules', component: lazyRouteComponent(() => import('./RulesPage'), 'RulesPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/mcp', component: lazyRouteComponent(() => import('./McpPage'), 'McpPage') }),
  ],
  navItems: [
    {
      to: '/knowledge',
      get label() {
        return knowledgeMessages.t('nav');
      },
      icon: BookOpen,
      order: 50,
    },
  ],
  sidebarSections: [
    { id: 'knowledge.pages', nav: '/knowledge', order: 5, component: KnowledgePagesSection },
    { id: 'knowledge.tree', nav: '/knowledge', order: 10, component: KnowledgeTreeSection },
  ],
  rightSidebarSections: [
    {
      id: 'knowledge.doc',
      nav: '/knowledge',
      order: 10,
      match: isDocPath,
      get title() {
        return knowledgeMessages.t('docDetails');
      },
      component: DocDetailsSection,
    },
  ],
  settingsPanels: [
    {
      id: 'knowledge-search',
      get label() {
        return knowledgeMessages.t('nav');
      },
      icon: Sparkles,
      order: 40,
      component: SemanticSettingsPanel,
    },
  ],
  Background: KnowledgeRealtime,
});
