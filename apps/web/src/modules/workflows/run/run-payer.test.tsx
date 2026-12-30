import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Catalog, RunDetail } from '../types';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  useSession: () => ({ user: { id: 'me' }, hasRole: () => false }),
}));

const { RunFacts } = await import('./run-bar');
const { runMessages } = await import('./run-messages');
const { t: rt } = runMessages;

afterEach(cleanup);

const catalog = { members: [{ id: 'ada', name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl: null, role: 'member' }], agents: [], actions: [] } as unknown as Catalog;

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  Link: ({ children, params }: { children: ReactNode; params: { taskId: string } }) => <a href={`/tasks/${params.taskId}`}>{children}</a>,
}));

function detail(payer: RunDetail['run']['payer']): RunDetail {
  return {
    run: {
      id: 'run-1',
      workflowId: 'wf-1',
      workflowVersion: 1,
      status: 'running',
      context: {},
      startedBy: { kind: 'system' },
      startedAt: '2026-12-15T10:00:00.000Z',
      finishedAt: null,
      steps: [],
      provenance: null,
      ...(payer === undefined ? {} : { payer }),
    },
  } as unknown as RunDetail;
}

const paysFact = () => screen.getByText(rt('pays')).parentElement;

describe('the Pays fact on the run page (D9, PLQ-717)', () => {
  it('names the payer from the run, not the starter', () => {
    render(<RunFacts detail={detail({ userId: 'ada', rule: 'workflow' })} catalog={catalog} />);
    expect(paysFact()?.textContent).toContain('Ada Lovelace');
    expect(screen.getByText('Ada Lovelace').getAttribute('title')).toBe(rt('paysTitle'));
  });

  it('says nothing when the viewer pays (PLQ-981)', () => {
    render(<RunFacts detail={detail({ userId: 'me', rule: 'workflow' })} catalog={catalog} />);
    expect(screen.queryByText(rt('pays'))).toBeNull();
  });

  it('says nobody pays when the run has no payer', () => {
    render(<RunFacts detail={detail(null)} catalog={catalog} />);
    expect(screen.getByText(rt('paysNobody')).getAttribute('title')).toBe(rt('paysNobodyTitle'));
  });

  it('links the task the run works on', () => {
    const d = detail({ userId: 'me', rule: 'workflow' });
    d.run.context = { task: { id: 't1', number: 2, title: 'Fix sign-in' } };
    render(<RunFacts detail={d} catalog={catalog} />);
    expect(screen.getByRole('link', { name: '#2 Fix sign-in' }).getAttribute('href')).toBe('/tasks/t1');
  });

  it('falls back to an unknown person when the payer left the team', () => {
    render(<RunFacts detail={detail({ userId: 'gone', rule: 'workflow' })} catalog={catalog} />);
    expect(paysFact()?.textContent).toContain(rt('paysUnknown'));
  });
});
