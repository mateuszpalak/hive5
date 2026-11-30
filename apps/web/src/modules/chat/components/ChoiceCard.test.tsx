import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { JsonObject, MessageChoices } from '@hive/contracts';
import type { ChatMessage } from '../types';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  useSession: () => ({ user: { id: 'ala' }, org: { id: 'org-1' } }),
  api: {},
}));
const answerChoice = vi.fn();
vi.mock('../api', () => ({ chatKeys: { messages: () => ['m'], thread: () => ['t'] }, chatApi: { answerChoice: (...a: unknown[]) => answerChoice(...a) } }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { cardChoices, choiceKeyFromEvent, choiceLock, expiresInLabel, toggleChoice } from '../choices';
import { ChoiceCard } from './ChoiceCard';

const lookup = { userName: (id: string) => (id === 'bob' ? 'Bob Nowak' : 'Ala Kowalska'), agentName: () => 'Asystent', actorName: () => 'Asystent' };
const base: MessageChoices = {
  question: 'Którą bazę wybieramy?',
  options: [
    { key: 'A', label: 'SQLite', description: 'jeden plik' },
    { key: 'B', label: 'Postgres' },
    { key: 'C', label: 'Bez bazy' },
  ],
  allowOther: true,
  multiple: false,
  agentId: 'agent',
  addressedTo: 'ala',
  expiresAt: null,
};
const msg = (choices: MessageChoices): ChatMessage =>
  ({
    id: 'card',
    channelId: 'c1',
    threadId: null,
    conversationId: null,
    author: { kind: 'agent', id: 'agent' },
    body: '',
    metadata: { choices },
    mentions: [],
    attachments: [],
    reactions: [],
    replyCount: 0,
    createdAt: new Date().toISOString(),
  }) as unknown as ChatMessage;

function render(ui: ReactElement) {
  const qc = new QueryClient();
  return rtlRender(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** the card as the last message of the timeline */
function inTimeline(choices: MessageChoices, canWrite = true) {
  return render(
    <div role="log">
      <div data-message-id="older" />
      <div data-message-id="card">
        <ChoiceCard message={msg(choices)} choices={choices} lookup={lookup} canWrite={canWrite} />
      </div>
    </div>,
  );
}

beforeEach(() => {
  answerChoice.mockReset();
  answerChoice.mockResolvedValue({ message: msg(base), reply: { ...msg(base), id: 'reply', metadata: {} } });
});
afterEach(cleanup);

describe('choice card logic', () => {
  it('locks, letters, toggles and expiry labels', () => {
    expect(choiceLock(base, 'ala', true)).toBeNull();
    expect(choiceLock(base, 'bob', true)).toBe('not_addressed');
    expect(choiceLock({ ...base, addressedTo: null }, 'bob', false)).toBe('no_write');
    expect(choiceLock({ ...base, expiresAt: new Date(Date.now() - 1).toISOString() }, 'ala', true)).toBe('expired');
    expect(choiceLock({ ...base, answer: { userId: 'ala', keys: ['A'], answeredAt: '' } }, 'ala', true)).toBe('answered');
    const key = (k: string, mod = {}) => choiceKeyFromEvent({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mod }, base);
    expect(key('b')).toBe('B');
    expect(key('D')).toBeNull(); // no such option
    expect(key('a', { metaKey: true })).toBeNull();
    expect(toggleChoice(['C'], 'A')).toEqual(['A', 'C']);
    expect(toggleChoice(['A', 'C'], 'A')).toEqual(['C']);
    const now = new Date('2026-01-01T10:00:00Z');
    expect(expiresInLabel('2026-01-01T10:40:00Z', now)).toBe('za 40 min');
    expect(expiresInLabel('2026-01-01T13:00:00Z', now)).toBe('za 3 godz.');
  });
});

describe('ChoiceCard', () => {
  it('is a radiogroup; a click answers with that option', async () => {
    inTimeline(base);
    const group = screen.getByRole('radiogroup', { name: 'Którą bazę wybieramy?' });
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(3);
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /Postgres/ })));
    expect(answerChoice).toHaveBeenCalledWith('card', { keys: ['B'] });
  });

  it('the letter key answers when the card is last and nobody types, but not from the composer', async () => {
    inTimeline(base);
    const composer = document.createElement('textarea');
    document.body.appendChild(composer);
    await act(async () => fireEvent.keyDown(composer, { key: 'c' }));
    expect(answerChoice).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(document.body, { key: 'c' }));
    expect(answerChoice).toHaveBeenCalledWith('card', { keys: ['C'] });
    composer.remove();
  });

  it('arrow keys move focus between options; a letter answers from inside the card', async () => {
    inTimeline(base);
    const first = screen.getByRole('radio', { name: /SQLite/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Postgres/ }));
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: 'a' }));
    expect(answerChoice).toHaveBeenCalledWith('card', { keys: ['A'] });
  });

  it('multi-select toggles with letters and sends with the free text', async () => {
    inTimeline({ ...base, multiple: true });
    expect(screen.getByRole('group', { name: 'Którą bazę wybieramy?' })).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.body, { key: 'c' }));
    await act(async () => fireEvent.click(screen.getByRole('checkbox', { name: /SQLite/ })));
    expect(screen.getByRole('checkbox', { name: /SQLite/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Inna odpowiedź…' }));
    fireEvent.change(screen.getByLabelText('Inna odpowiedź'), { target: { value: 'Redis' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Wyślij (3)' })));
    expect(answerChoice).toHaveBeenCalledWith('card', { keys: ['A', 'C'], other: 'Redis' });
  });

  it('shows the answer read-only, and who may answer when it is not you', async () => {
    inTimeline({ ...base, answer: { userId: 'bob', keys: ['B'], answeredAt: new Date().toISOString() } });
    expect(screen.getByRole('radio', { name: /Postgres/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Odpowiedź: Bob Nowak/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /SQLite/ })));
    expect(answerChoice).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Inna odpowiedź…' })).toBeNull();
    cleanup();
    inTimeline({ ...base, addressedTo: 'bob' });
    expect(screen.getByText('Odpowiada Bob Nowak.')).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.body, { key: 'a' }));
    expect(answerChoice).not.toHaveBeenCalled();
  });

  it('PLQ-432: a decision request shows the waiting chip, its context and the recommended option; the answer posts no reply', async () => {
    const decision: MessageChoices = {
      ...base,
      allowOther: false,
      agentId: null,
      options: [
        { key: 'A', label: 'Tak', recommended: true },
        { key: 'B', label: 'Nie' },
      ],
      decision: { id: 'd1', via: 'token', tokenName: 'CI – wdrożenia', context: 'Migracja **0042** zablokuje tabelę.' },
    };
    answerChoice.mockResolvedValueOnce({ message: msg(decision), reply: null });
    inTimeline(decision);
    expect(screen.getByText('Czeka na decyzję')).toBeTruthy();
    expect(screen.getByText(/ze skryptu „CI – wdrożenia”/)).toBeTruthy();
    expect(screen.getByText('0042').tagName).toBe('STRONG');
    expect(screen.getByRole('radio', { name: /Tak/ }).textContent).toContain('Polecane');
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /Tak/ })));
    expect(answerChoice).toHaveBeenCalledWith('card', { keys: ['A'] });
    cleanup();
    // withdrawn by its asker (the run stopped): read-only, no chip
    inTimeline({ ...decision, decision: { ...decision.decision!, cancelled: true } });
    expect(screen.getByText('Pytanie zostało wycofane.')).toBeTruthy();
    expect(screen.queryByText('Czeka na decyzję')).toBeNull();
    expect(choiceLock({ ...decision, decision: { ...decision.decision!, cancelled: true } }, 'ala', true)).toBe('cancelled');
  });

  it('PLQ-432: cardChoices trusts a person-authored card only as a decision the server tagged', () => {
    const decision: MessageChoices = { ...base, agentId: null, decision: { id: 'd1', via: 'token' } };
    const asUser = (metadata: JsonObject) => ({ author: { kind: 'user' as const, id: 'ala' }, metadata });
    expect(cardChoices(asUser({ choices: decision as never, decisionId: 'd1' }))).toBeTruthy();
    expect(cardChoices(asUser({ choices: decision as never }))).toBeNull();
    expect(cardChoices(asUser({ choices: base as never }))).toBeNull();
    expect(cardChoices({ author: { kind: 'agent', id: 'agent' }, metadata: { choices: base as never } })).toBeTruthy();
  });
});
