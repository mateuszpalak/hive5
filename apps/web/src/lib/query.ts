import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
    mutations: { retry: false },
  },
});

/** Shared query keys for core data. Modules use their own prefix: ['chat', …], ['tasks', …]. */
export const coreKeys = {
  me: ['core', 'me'] as const,
  authConfig: ['core', 'auth-config'] as const,
  projects: (orgId: string) => ['core', 'projects', orgId] as const,
  members: (orgId: string) => ['core', 'members', orgId] as const,
  /** one member with profile (GET /api/orgs/:orgId/members/:userId) */
  member: (orgId: string, userId: string) => ['core', 'member', orgId, userId] as const,
  tokens: ['core', 'tokens'] as const,
};
