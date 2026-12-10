import { useNavigate, useRouterState } from '@tanstack/react-router';

export function useSettingsTab<P extends { id: string }>(panels: P[]) {
  const searchTab: unknown = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['tab'] as string | undefined });
  const navigate = useNavigate();
  const current = panels.find((p) => p.id === searchTab) ?? panels[0]!;
  const setTab = (id: string) => void navigate({ to: '/settings', search: { tab: id } as never, replace: true });
  return { current, setTab };
}
