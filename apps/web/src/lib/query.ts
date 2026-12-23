import { QueryClient } from '@tanstack/react-query';
import { ApiError, ContractError } from './api';
import { subscribeLocale } from './i18n';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ContractError) && !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
    mutations: { retry: false },
  },
});

subscribeLocale(() => void queryClient.invalidateQueries({ queryKey: ['dashboard'] }));

export const coreKeys = {
  me: ['core', 'me'] as const,
  authConfig: ['core', 'auth-config'] as const,
  setupStatus: ['core', 'setup-status'] as const,
  projects: (orgId: string) => ['core', 'projects', orgId] as const,
  members: (orgId: string) => ['core', 'members', orgId] as const,
  member: (orgId: string, userId: string) => ['core', 'member', orgId, userId] as const,
  tokens: ['core', 'tokens'] as const,
  password: ['core', 'password'] as const,
  invites: (orgId: string) => ['core', 'invites', orgId] as const,
};
