import { QueryClient } from '@tanstack/react-query';
import { ApiError, ContractError } from './api';
import { subscribeLocale } from './i18n';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      // a 4xx or a contract mismatch (PLQ-422) will not change on a retry
      retry: (count, err) => !(err instanceof ContractError) && !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
    mutations: { retry: false },
  },
});

/**
 * PLQ-490 (D42): Dashboard and Inbox cards (`['dashboard', …]`, also the status bar) are written by
 * the server in the language of the request; a language switch fetches them again.
 */
subscribeLocale(() => void queryClient.invalidateQueries({ queryKey: ['dashboard'] }));

/** Shared query keys for core data. Modules use their own prefix: ['chat', …], ['tasks', …]. */
export const coreKeys = {
  me: ['core', 'me'] as const,
  authConfig: ['core', 'auth-config'] as const,
  /** PLQ-527: GET /api/setup (does the server still need its first admin?) */
  setupStatus: ['core', 'setup-status'] as const,
  projects: (orgId: string) => ['core', 'projects', orgId] as const,
  members: (orgId: string) => ['core', 'members', orgId] as const,
  /** one member with profile (GET /api/orgs/:orgId/members/:userId) */
  member: (orgId: string, userId: string) => ['core', 'member', orgId, userId] as const,
  tokens: ['core', 'tokens'] as const,
  /** PLQ-477: pending org invites (GET /api/orgs/:orgId/invites, admins) */
  invites: (orgId: string) => ['core', 'invites', orgId] as const,
};
