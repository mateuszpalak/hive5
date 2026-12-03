import { describe, expect, it } from 'vitest';
import { askableAgents, askBody, askLink, askOnMessage, defaultAgent, isAskKey, type AskAgent, type AskProgress } from './ask';

const agent = (id: string, p: Partial<AskAgent> = {}): AskAgent => ({ id, slug: id, name: id.toUpperCase(), avatar: null, role: '', ...p });

describe('picking the agent', () => {
  const list = askableAgents([
    agent('b'),
    agent('a'),
    agent('off', { disabledAt: '2026-01-01T00:00:00Z' }),
    agent('closed', { invocationPolicy: { mode: 'nobody' } }),
    agent('p', { knowledgeScope: { kind: 'project', projectId: 'P1' } }),
  ]);
  it('offers agents that can be asked, by name', () => {
    expect(list.map((a) => a.id)).toEqual(['a', 'b', 'p']);
  });
  it('defaults to the last one asked, else the project agent, else the first', () => {
    expect(defaultAgent(list, 'b', 'P1')!.id).toBe('b');
    expect(defaultAgent(list, 'gone', 'P1')!.id).toBe('p');
    expect(defaultAgent(list, undefined, null)!.id).toBe('a');
    expect(defaultAgent([], undefined, null)).toBeNull();
  });
});

describe('the request', () => {
  it('adds the project as a context line under the request', () => {
    expect(askBody('  Przejrzyj PR #12 ', null)).toBe('Przejrzyj PR #12');
    expect(askBody('Przejrzyj PR #12', 'Sklep')).toBe('Przejrzyj PR #12\n\n_Projekt: Sklep_');
  });
  it('links to the new conversation tab', () => {
    expect(askLink({ channelId: 'ch', conversationId: 'cv' })).toBe('/chat/ch?c=cv');
    expect(askLink({})).toBeNull();
  });
});

describe('progress from chat events', () => {
  const base: AskProgress = { id: 'ask-1', agentId: 'ag', agentName: 'AG', text: 'x', status: 'sent', channelId: 'ch', conversationId: 'cv', messageId: 'm1' };
  const msg = (p: Partial<Parameters<typeof askOnMessage>[1]>): Parameters<typeof askOnMessage>[1] => ({
    id: 'r1',
    channelId: 'ch',
    conversationId: 'cv',
    author: { kind: 'agent', id: 'ag' },
    body: '',
    metadata: {},
    ...p,
  });

  it('follows the reply placeholder until it is final', () => {
    const working = askOnMessage(base, msg({ metadata: { streaming: true, inReplyTo: 'm1' } }));
    expect(working).toMatchObject({ status: 'working', replyId: 'r1' });
    const done = askOnMessage(working, msg({ body: 'Gotowe:   wszystko\nzielone', metadata: { streaming: false, status: 'succeeded' } }));
    expect(done).toMatchObject({ status: 'done', note: 'Gotowe: wszystko zielone' });
    expect(askOnMessage(done, msg({ body: 'later' }))).toBe(done);
  });
  it('ignores other tabs, other agents and people', () => {
    expect(askOnMessage(base, msg({ conversationId: 'other', metadata: { streaming: true } }))).toBe(base);
    expect(askOnMessage(base, msg({ author: { kind: 'agent', id: 'zz' }, metadata: { streaming: true } }))).toBe(base);
    expect(askOnMessage(base, msg({ author: { kind: 'user', id: 'u' } }))).toBe(base);
    expect(askOnMessage(base, msg({ metadata: { streaming: true, inReplyTo: 'someone-else' } }))).toBe(base);
  });
  it('reports refusals and a blocked payer', () => {
    expect(askOnMessage(base, msg({ author: { kind: 'system' }, body: 'Agent jest wyłączony.', metadata: { kind: 'agent_unavailable', agentId: 'ag' } }))).toMatchObject({
      status: 'failed',
      note: 'Agent jest wyłączony.',
    });
    expect(askOnMessage(base, msg({ metadata: { streaming: false, payerBlocked: 'no_account' } }))).toMatchObject({ status: 'failed' });
  });
});

describe('the "/" key', () => {
  const key = (init: Partial<KeyboardEvent>) => ({ key: '/', code: 'Slash', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init });
  it('is the typed "/", also when the layout needs Shift for it', () => {
    expect(isAskKey(key({}))).toBe(true);
    expect(isAskKey(key({ code: 'Digit7', shiftKey: true }))).toBe(true);
    expect(isAskKey(key({ key: '.', code: 'Slash' }))).toBe(true);
  });
  it('is not ⌘/ (help), Ctrl/, ⌥/ or "?"', () => {
    expect(isAskKey(key({ metaKey: true }))).toBe(false);
    expect(isAskKey(key({ ctrlKey: true }))).toBe(false);
    expect(isAskKey(key({ altKey: true }))).toBe(false);
    expect(isAskKey(key({ key: '?', shiftKey: true }))).toBe(false);
  });
});
