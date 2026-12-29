import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const data = { run: { id: 'r1', status: 'running', prompt: 'Fix the login', context: {}, usage: null }, agent: null, approvals: [], worktree: true };
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ user: { id: 'u1' }, hasRole: () => false }), useBreadcrumbTail: () => undefined }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({ runId: 'r1' }),
  useLocation: () => '',
}));
vi.mock('../api', () => ({ useMarkSeen: () => ({ mutate: () => undefined }), useRun: () => ({ data, isLoading: false, error: null }) }));
vi.mock('../components', () => ({ AgentAvatar: () => null, RunStatusBadge: () => null }));
vi.mock('../review/DiffComments', () => ({ commentDomId: String }));
vi.mock('../review/ResultReviewPanel', () => ({ ResultReviewPanel: () => null }));
vi.mock('../review/ReviewCards', () => ({ useRunPageReview: () => null }));
vi.mock('../review/WorktreePanel', () => ({ WorktreePanel: () => null }));
vi.mock('./NextStep', () => ({ NextStep: () => <div data-testid="next-step" /> }));
vi.mock('./RunDetails', () => ({ RunDetails: () => null }));
vi.mock('./RunHeader', () => ({ PrivateRun: () => null, RunHeader: () => <header />, RunMenu: () => null, useCanHandOff: () => false }));
vi.mock('./RunHeaderParts', () => ({ RunPayer: () => null, StopButton: () => null }));
vi.mock('./RunMessage', () => ({ RunMessage: () => null }));
vi.mock('./RunWork', () => ({ RunWork: () => null }));
vi.mock('./use-live-run', () => ({
  useLiveRun: () => ({ activity: { isLoading: false }, rows: [], transcript: { status: null, items: [], usage: null } }),
  useStickToBottom: () => ({ scroller: { current: null }, onScroll: () => undefined, letGo: () => undefined }),
}));
vi.mock('./use-run-changes', () => ({ useRunChanges: () => ({ exist: true, source: 'worktree', count: 3 }) }));

const { RunPage } = await import('../RunPage');

afterEach(cleanup);

it('the tabs come right after the header, so no next step can move them (PLQ-941, D206)', () => {
  render(<RunPage />);
  const headerIsRightBeforeTheTabs = () => screen.getByRole('tablist').parentElement!.previousElementSibling === screen.getByRole('banner');
  expect(headerIsRightBeforeTheTabs()).toBe(true);
  expect(screen.getByTestId('next-step')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('tab')[1]!);
  expect(screen.getByTestId('run-changes')).toBeTruthy();
  expect(screen.getByTestId('next-step')).toBeTruthy();
  expect(headerIsRightBeforeTheTabs()).toBe(true);
});
