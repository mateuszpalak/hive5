import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const navigate = vi.fn();
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useAgentList: () => ({ data: [] }) }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

import { WorkingNow } from './WorkingNow';

afterEach(cleanup);

describe('Working now on Home (PLQ-974)', () => {
  it('shows the working agents and opens the run; a waiting one is in the list above', () => {
    render(
      <WorkingNow
        agents={[
          { id: 'a1', name: 'Bug Triager', status: 'blocked', runId: 'r1' },
          { id: 'a2', name: 'QA Tester', status: 'working', runId: 'r2' },
        ]}
      />,
    );
    expect(screen.queryByText('Bug Triager')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /QA Tester/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/runs/$runId', params: { runId: 'r2' } });
  });

  it('takes no room when nobody works', () => {
    expect(render(<WorkingNow agents={[]} />).container.innerHTML).toBe('');
  });
});
