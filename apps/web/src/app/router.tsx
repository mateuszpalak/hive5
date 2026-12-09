import { createRootRoute, createRoute, createRouter, Navigate } from '@tanstack/react-router';
import { webModules, navItems, moduleOf } from './modules';
import { tagModuleRoutes } from './ModuleOffPage';
import { isModuleOn } from '@/lib/org-modules';
import { AppGate } from './App';
import { HomePage, NotFoundPage } from './pages';
import { SettingsPage } from './SettingsPage';
import { PersonPage } from './profile/PersonPage';
import { SupportPage } from './support/SupportPage';
import { WhatsNewPage } from './whats-new/WhatsNewPage';

const rootRoute = createRootRoute({ component: AppGate, notFoundComponent: NotFoundPage });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => {
    // PLQ-639 (D86): the first section of a module that is on in the org
    const first = navItems.find((n) => isModuleOn(moduleOf(n) ?? ''));
    return first ? <Navigate to={first.to} replace /> : <HomePage />;
  },
});

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/home', component: HomePage });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage });

const supportRoute = createRoute({ getParentRoute: () => rootRoute, path: '/support', component: SupportPage });

// D77: the release notes of every version (Support and ⌘K link here)
const whatsNewRoute = createRoute({ getParentRoute: () => rootRoute, path: '/whats-new', component: () => <WhatsNewPage /> });

const personRoute = createRoute({ getParentRoute: () => rootRoute, path: '/people/$userId', component: PersonPage });

const moduleRoutes = webModules.flatMap((m) => tagModuleRoutes(m.id, m.routes?.(rootRoute) ?? []));

export const routeTree = rootRoute.addChildren([indexRoute, homeRoute, settingsRoute, supportRoute, whatsNewRoute, personRoute, ...moduleRoutes]);

// The router starts a view transition per navigation but never observes its `ready` promise, so a
// transition skipped by a quicker next navigation surfaced as an unhandled AbortError. Swallow only that.
if (typeof document !== 'undefined' && typeof document.startViewTransition === 'function') {
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = ((arg?: Parameters<typeof start>[0]) => {
    const transition = start(arg);
    transition.ready.catch((err: unknown) => {
      if (!(err instanceof DOMException && err.name === 'AbortError')) throw err;
    });
    return transition;
  }) as typeof document.startViewTransition;
}

export const router = createRouter({ routeTree, defaultPreload: 'intent', scrollRestoration: true, defaultViewTransition: true });
