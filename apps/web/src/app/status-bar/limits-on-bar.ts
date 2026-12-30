import { useSession } from '../session';
import { readStatusBar, resolveStatusBar } from './settings';

export function useLimitsOnBar(): boolean {
  const { visible, items } = resolveStatusBar(readStatusBar(useSession().settings));
  return visible && items.limits;
}
