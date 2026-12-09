import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { BookOpen, Sparkles } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { knowledgeMessages } from './messages';
import { knowledgePaletteSources } from './palette';
import { KnowledgeRealtime } from './KnowledgeRealtime';
import { SemanticSettingsPanel } from './SemanticSettingsPanel';

/** Wiedza: "second brain" of the org (PLAN §10). */
export default defineWebModule({
  id: 'knowledge',
  // PLQ-635: this module's items of the ⌘K palette
  paletteSources: knowledgePaletteSources,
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
