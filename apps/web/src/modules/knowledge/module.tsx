import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { settingsPanelMessages } from './settings-panel.messages';
import { BookOpen } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useKnowledgeSearchValue } from './settings-values';
import { knowledgeMessages } from './messages';
import { knowledgePanelViews } from './views';
import { NewDocumentAction } from './panel';
import { knowledgePaletteSources } from './palette';
import { KnowledgeRealtime } from './KnowledgeRealtime';
import { SemanticSettingsPanel } from './SemanticSettingsPanel';

export default defineWebModule({
  id: 'knowledge',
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
      useViews: knowledgePanelViews,
      panelAction: NewDocumentAction,
      menuPlacement: 'more',
    },
  ],
  settingsSections: [
    {
      id: 'knowledge-search',
      get label() {
        return settingsPanelMessages.t('label');
      },
      get hint() {
        return settingsPanelMessages.t('hint');
      },
      order: 40,
      panel: 'knowledge-search',
      scope: 'org',
      keywords: ['semantyczne', 'semantic', 'indeks', 'index', 'embedding', 'wyszukiwanie', 'search'],
      component: SemanticSettingsPanel,
      useValue: useKnowledgeSearchValue,
    },
  ],
  Background: KnowledgeRealtime,
});
