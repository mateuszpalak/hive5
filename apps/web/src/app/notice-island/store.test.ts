import { afterEach, describe, expect, it } from 'vitest';
import type { IslandNotice } from '../../module-api';
import { clearNotices, currentNotice, dismissNotice, getNoticeState, noticeFromNotification, pushNotice, setNoticeEngaged, stepNotice } from './store';

const at = '2026-11-28T10:00:00.000Z';
const note = (key: string, extra: Partial<IslandNotice> = {}): IslandNotice => ({ key, kind: 'dm', title: key, body: '', link: null, createdAt: at, sticky: false, ...extra });

afterEach(() => {
  setNoticeEngaged(false);
  clearNotices();
});

describe('noticeFromNotification', () => {
  const n = (kind: Parameters<typeof noticeFromNotification>[0]['kind'], link?: string) => ({ id: 'n1', kind, title: 'T', body: 'B', createdAt: at, ...(link ? { link } : {}) });

  it('takes mentions, DMs and thread replies, keyed by the message', () => {
    expect(noticeFromNotification(n('mention', '/chat/c1?c=t1&message=m1'))).toMatchObject({ key: 'chat:m1', kind: 'mention', sticky: false, link: '/chat/c1?c=t1&message=m1' });
    expect(noticeFromNotification(n('dm', '/chat/c1?message=m2'))).toMatchObject({ key: 'chat:m2', kind: 'dm' });
    expect(noticeFromNotification(n('thread', '/chat/c1?thread=r1&message=m3'))).toMatchObject({ key: 'chat:m3', kind: 'thread' });
  });

  it('turns approvals into decisions that stay: tool approvals, handoffs, the rest', () => {
    expect(noticeFromNotification(n('approval', '/agents/runs/r9'))).toMatchObject({ key: 'run:r9', kind: 'approval', sticky: true });
    expect(noticeFromNotification(n('approval', '/team?handoff=h1'))).toMatchObject({ key: 'handoff:h1', kind: 'handoff', sticky: true });
    expect(noticeFromNotification(n('approval', '/workflows/runs/w1'))).toMatchObject({ key: 'n:n1', kind: 'decision', sticky: true });
  });

  it('PLQ-432: a choice card / decision request waiting for me is one sticky choice notice per card', () => {
    expect(noticeFromNotification(n('approval', '/chat/c1?thread=r1&message=m7'))).toMatchObject({ key: 'chat:m7', kind: 'choice', sticky: true });
    // the chat watcher pushes the same key: the island merges them
    pushNotice({ key: 'chat:m7', kind: 'choice', title: 'Asystent czeka na Twoją decyzję', body: 'Q', link: '/chat/c1?message=m7', createdAt: at, sticky: true });
    pushNotice(noticeFromNotification(n('approval', '/chat/c1?message=m7'))!);
    expect(getNoticeState().list).toHaveLength(1);
  });

  it('leaves other app messages to the toast', () => {
    for (const kind of ['task', 'workflow', 'agent', 'system', 'reminder'] as const) expect(noticeFromNotification(n(kind, '/tasks'))).toBeNull();
  });

  it('PLQ-617: a "Wait for me" run that finished is a plain notice (never sticky), one per run', () => {
    expect(noticeFromNotification(n('agent', '/agents/runs/r1#waiting'))).toMatchObject({ key: 'waiting:/agents/runs/r1', kind: 'agent_waiting', sticky: false });
  });

  it('PLQ-561: "N agent decisions to review" is a plain notice (never sticky), one per flow', () => {
    expect(noticeFromNotification(n('agent', '/agents/runs/r1#agent-decisions'))).toMatchObject({ key: 'agent-decisions:/agents/runs/r1', kind: 'agent_decisions', sticky: false });
    const wf = noticeFromNotification(n('agent', '/dashboard?tab=inbox&filter=agent_decisions&item=flow%3Aw1#agent-decisions'));
    expect(wf).toMatchObject({ key: 'agent-decisions:/dashboardflow:w1', kind: 'agent_decisions', sticky: false });
    // an ordinary "agent finished" stays a toast
    expect(noticeFromNotification(n('agent', '/agents/runs/r1'))).toBeNull();
  });
});

describe('notice queue', () => {
  it('shows the newest arrival and announces each one once', () => {
    pushNotice(note('a'));
    pushNotice(note('b'));
    const s = getNoticeState();
    expect(currentNotice(s)?.key).toBe('b');
    expect(s.announce?.key).toBe('b');
    const seq = s.announce!.seq;
    pushNotice(note('b', { title: 'b again' }));
    expect(getNoticeState().list).toHaveLength(2);
    expect(getNoticeState().announce?.seq).toBe(seq);
  });

  it('does not switch away while I am busy with the island', () => {
    pushNotice(note('a'));
    setNoticeEngaged(true);
    pushNotice(note('b'));
    expect(currentNotice(getNoticeState())?.key).toBe('a');
    stepNotice(1);
    expect(currentNotice(getNoticeState())?.key).toBe('b');
    stepNotice(1);
    expect(currentNotice(getNoticeState())?.key).toBe('a');
  });

  it('a waiting decision stays shown when a plain message arrives', () => {
    pushNotice(note('run:r1', { kind: 'approval', sticky: true }));
    pushNotice(note('chat:m1'));
    expect(currentNotice(getNoticeState())?.key).toBe('run:r1');
    pushNotice(note('handoff:h1', { kind: 'handoff', sticky: true }));
    expect(currentNotice(getNoticeState())?.key).toBe('handoff:h1');
  });

  it('keeps a decision a decision when the same source notifies again', () => {
    pushNotice(note('chat:m1', { kind: 'choice', sticky: true }));
    pushNotice(note('chat:m1', { kind: 'dm', sticky: false }));
    expect(getNoticeState().list[0]).toMatchObject({ kind: 'choice', sticky: true });
  });

  it('moves on to the neighbour when the shown one goes', () => {
    pushNotice(note('a'));
    pushNotice(note('b'));
    pushNotice(note('c'));
    stepNotice(-1); // b
    dismissNotice('b');
    expect(currentNotice(getNoticeState())?.key).toBe('c');
    dismissNotice('c');
    expect(currentNotice(getNoticeState())?.key).toBe('a');
  });

  it('drops the oldest non-decisions first when the queue is full', () => {
    pushNotice(note('decision', { sticky: true, kind: 'approval' }));
    for (let i = 0; i < 12; i++) pushNotice(note(`m${i}`));
    const keys = getNoticeState().list.map((n) => n.key);
    expect(keys).toHaveLength(12);
    expect(keys).toContain('decision');
    expect(keys).not.toContain('m0');
  });
});
