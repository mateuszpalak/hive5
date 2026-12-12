import { useNavigate, useRouterState } from '@tanstack/react-router';
import { TAB_ALIASES } from './panels';

export function useSettingsTab<P extends { id: string }>(panels: P[]) {
  const searchTab: unknown = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['tab'] as string | undefined });
  const navigate = useNavigate();
  const wanted = typeof searchTab === 'string' ? (TAB_ALIASES[searchTab] ?? searchTab) : searchTab;
  const current = panels.find((p) => p.id === wanted) ?? panels[0]!;
  const setTab = (id: string) => void navigate({ to: '/settings', search: { tab: id } as never, replace: true });
  return { current, setTab };
}
