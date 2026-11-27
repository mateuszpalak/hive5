import { createRootRoute, createRoute, createRouter, Navigate } from '@tanstack/react-router';
import { webModules, navItems } from './modules';
import { AppGate } from './App';
import { HomePage, NotFoundPage } from './pages';
import { SettingsPage } from './SettingsPage';

const rootRoute = createRootRoute({ component: AppGate, notFoundComponent: NotFoundPage });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => {
    const first = navItems[0];
    return first ? <Navigate to={first.to} replace /> : <HomePage />;
  },
});

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/home', component: HomePage });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage });

const moduleRoutes = webModules.flatMap((m) => m.routes?.(rootRoute) ?? []);

export const routeTree = rootRoute.addChildren([indexRoute, homeRoute, settingsRoute, ...moduleRoutes]);

export const router = createRouter({ routeTree, defaultPreload: 'intent', scrollRestoration: true, defaultViewTransition: true });
