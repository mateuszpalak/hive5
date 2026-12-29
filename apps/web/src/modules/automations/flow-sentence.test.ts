import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { flowSentence } from './flow-sentence';

beforeEach(() => setLocalePreference('en'));
afterEach(() => setLocalePreference('pl'));

describe('automation row sentence (D227)', () => {
  it('says when a schedule runs and what happens, in order', () => {
    expect(flowSentence('schedule', 'On weekdays at 09:00', ['Agent Bug Triager', 'Message to #general'])).toBe('On weekdays at 09:00: agent Bug Triager, then message to #general');
  });

  it('joins an event and its action in words', () => {
    expect(flowSentence('webhook', 'Sentry: New issue', ['Agent Bug Triager'])).toBe('Sentry: New issue, then agent Bug Triager');
  });

  it('is only the trigger without actions', () => {
    expect(flowSentence('event', 'Task created', [])).toBe('Task created');
  });
});
