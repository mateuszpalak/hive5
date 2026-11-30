import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { NODE_KIND_META, STEP_STATUS_META } from './meta';
import { workflowsMessages } from './messages';
import { edgeLabel } from './graph-utils';

// PLQ-478: the workflows module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('workflows in English', () => {
  it('labels nodes, steps, edges and counts', () => {
    setLocalePreference('en');
    expect(NODE_KIND_META.approval.label).toBe('Approval gate');
    expect(STEP_STATUS_META.needs_review.label).toBe('To review');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', condition: 'rejected' }, 'approval')).toBe('Rejected');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', label: 'Tak' }, 'condition')).toBe('Yes');
    expect([1, 2].map((count) => workflowsMessages.t('runsCount', { count }))).toEqual(['1 run', '2 runs']);
    setLocalePreference('pl');
    expect(NODE_KIND_META.approval.label).toBe('Bramka akceptacji');
    expect([1, 2, 5].map((count) => workflowsMessages.t('runsCount', { count }))).toEqual(['1 przebieg', '2 przebiegi', '5 przebiegów']);
  });
});
