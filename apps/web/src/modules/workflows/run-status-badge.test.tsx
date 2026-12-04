import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@tanstack/react-router', () => ({ Link: () => null }));
vi.mock('./api', () => ({ useRuns: () => ({ isLoading: false, data: [] }) }));

import { workflowsMessages } from './messages';
import { RunStatusBadge } from './RunsList';

const decision = workflowsMessages.t('runStatus.blocked');

afterEach(cleanup);

/** PLQ-578 (D60, D15): a run held only by a device is not waiting for a person, so it is never amber. */
describe('RunStatusBadge', () => {
  it('is amber ("waiting") for a blocked run a person has to act on', () => {
    render(<RunStatusBadge status="blocked" />);
    const badge = document.querySelector('[data-tone]');
    expect(badge?.getAttribute('data-tone')).toBe('waiting');
    expect(badge?.textContent).toContain(decision);
  });

  it('shows the device look, never amber, when the only open step waits for or has no device', () => {
    render(<RunStatusBadge status="blocked" deviceHold="waiting" />);
    const waiting = document.querySelector('[data-tone]');
    expect(waiting?.getAttribute('data-tone')).toBe('info');
    expect(waiting?.textContent).not.toContain(decision);
    cleanup();
    render(<RunStatusBadge status="blocked" deviceHold="blocked" />);
    expect(document.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
  });

  it('ignores a stale hold once the run is not blocked', () => {
    render(<RunStatusBadge status="running" deviceHold="waiting" />);
    expect(document.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('info');
    expect(document.body.textContent).not.toContain(decision);
  });
});
