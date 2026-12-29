import { useRouterState } from '@tanstack/react-router';
import { findSettingsPlace, type SettingsPanelInfo, type SettingsPlace } from './panels';

export interface SettingsLocation extends SettingsPlace {
  subviewId: string | null;
  visit: string;
}

export function useSettingsLocation(panels: readonly SettingsPanelInfo[]): SettingsLocation {
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const visit = useRouterState({ select: (s) => `${s.location.href} ${s.location.state?.__TSR_key ?? ''}` });
  const place = findSettingsPlace(panels, search['tab']);
  const wanted = place.section?.subview ? search[place.section.subview.param] : undefined;
  return { ...place, visit, subviewId: typeof wanted === 'string' && wanted ? wanted : null };
}
