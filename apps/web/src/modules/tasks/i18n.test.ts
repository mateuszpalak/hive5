import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import type { TaskActivity } from './types';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { activityText, PRIORITY_LABEL, relativeTime } = await import('./format');

// PLQ-478: the tasks module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

const activity = (kind: string, data: Record<string, unknown>) => ({ kind, data }) as unknown as TaskActivity;

describe('tasks in English', () => {
  it('labels priorities, times and activity', () => {
    setLocalePreference('en');
    expect(PRIORITY_LABEL.urgent).toBe('Urgent');
    expect(relativeTime(new Date().toISOString())).toBe('just now');
    expect(activityText(activity('status_changed', { fromName: 'To do', toName: 'Done', origin: 'linear' }), () => '')).toBe('moved from “To do” to “Done” (from Linear)');
    expect(activityText(activity('labels_changed', { added: ['bug'], removed: [] }), () => '')).toBe('added labels: bug');
    setLocalePreference('pl');
    expect(PRIORITY_LABEL.urgent).toBe('Pilny');
    expect(activityText(activity('commented', {}), () => '')).toBe('skomentował(a)');
  });
});
