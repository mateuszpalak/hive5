import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { BookOpen } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { KnowledgeRealtime } from './KnowledgeRealtime';

/** Wiedza — "second brain" of the org (PLAN §10). */
export default defineWebModule({
  id: 'knowledge',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/knowledge', component: lazyRouteComponent(() => import('./DocsPage'), 'DocsPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/new', component: lazyRouteComponent(() => import('./DocEditorPage'), 'DocEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/doc/$docId', component: lazyRouteComponent(() => import('./DocPage'), 'DocPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/doc/$docId/edit', component: lazyRouteComponent(() => import('./DocEditorPage'), 'DocEditorPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/memory', component: lazyRouteComponent(() => import('./MemoryPage'), 'MemoryPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/rules', component: lazyRouteComponent(() => import('./RulesPage'), 'RulesPage') }),
    createRoute({ getParentRoute: () => parent, path: '/knowledge/mcp', component: lazyRouteComponent(() => import('./McpPage'), 'McpPage') }),
  ],
  navItems: [{ to: '/knowledge', label: 'Wiedza', icon: BookOpen, order: 50 }],
  Background: KnowledgeRealtime,
});
