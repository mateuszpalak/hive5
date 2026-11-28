import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './types';
import { activeSlashQuery, filterCommands, fold, fuzzyScore, parseSlash, type SlashCommand } from './slash';
import { jumpLabel, newMessagesLabel, summarizeUnseen } from './unseen';
import { isBareLink, parsePermalink } from './permalink';
import { stoppableRuns } from './composer-commands';

const CH = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const TAB = '33333333-3333-4333-8333-333333333333';
const ME = 'u-me';

const msg = (id: string, patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  channelId: CH,
  threadId: null,
  author: { kind: 'user', id: 'u-ala' },
  body: 'x',
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: '2026-11-28T10:00:00.000Z',
  ...patch,
});

describe('slash commands (U2)', () => {
  const cmds: SlashCommand[] = [
    { name: 'zadanie', title: 'Utwórz zadanie', description: '', group: 'actions', run: () => {} },
    { name: 'zleć', aliases: ['zlec'], title: 'Zleć wykonanie…', description: '', group: 'actions', run: () => {} },
    { name: 'przypomnij', title: 'Przypomnij mi', description: '', group: 'actions', run: () => {} },
    { name: 'code-review', title: 'Reviewer', description: '', group: 'skills', insert: { text: 'x' } },
  ];

  it('folds Polish diacritics', () => {
    expect(fold('Zleć Łódź')).toBe('zlec lodz');
  });

  it('opens only for a „/” at the start, while the caret is in the first word', () => {
    expect(activeSlashQuery('/', 1)).toBe('');
    expect(activeSlashQuery('/zad', 4)).toBe('zad');
    expect(activeSlashQuery('/zadanie tekst', 14)).toBeNull();
    expect(activeSlashQuery('tekst /zad', 10)).toBeNull();
    expect(activeSlashQuery('/usr/bin', 4)).toBeNull();
  });

  it('ranks prefix > substring > subsequence and keeps actions first without a query', () => {
    expect(fuzzyScore('zad', 'zadanie')! > fuzzyScore('dan', 'zadanie')!).toBe(true);
    expect(fuzzyScore('zdn', 'zadanie')).not.toBeNull();
    expect(fuzzyScore('xyz', 'zadanie')).toBeNull();
    expect(filterCommands(cmds, '').map((c) => c.name)).toEqual(['zadanie', 'zleć', 'przypomnij', 'code-review']);
    expect(filterCommands(cmds, 'zlec')[0]!.name).toBe('zleć');
    expect(filterCommands(cmds, 'rev').map((c) => c.name)).toEqual(['code-review']);
    expect(filterCommands(cmds, 'pzp')[0]!.name).toBe('przypomnij');
  });

  it('parses only known action commands', () => {
    expect(parseSlash('/zadanie  Raport\nna jutro ', cmds)).toEqual({ command: cmds[0], rest: 'Raport\nna jutro' });
    expect(parseSlash('/ZLEC zrób to', cmds)?.command.name).toBe('zleć');
    expect(parseSlash('/przypomnij', cmds)).toEqual({ command: cmds[2], rest: '' });
    expect(parseSlash('/code-review', cmds)).toBeNull();
    expect(parseSlash('/etc/hosts', cmds)).toBeNull();
  });
});

describe('„Do najnowszych” (U3)', () => {
  const lookup = { actorName: (a: { kind: string; id?: string }) => (a.id === 'agent-1' ? 'Kodiak' : a.id === 'u-ola' ? 'Ola' : 'Ala') };

  it('counts what arrived, newest authors first, and notices a mention of me (not automations)', () => {
    const messages = [
      msg('m1'),
      msg('m2', { author: { kind: 'agent', id: 'agent-1' } }),
      msg('m3', { author: { kind: 'user', id: 'u-ola' }, mentions: [{ kind: 'user', id: ME, auto: true }] }),
      msg('m4', { deletedAt: '2026-11-28T10:01:00.000Z' }),
    ];
    const s = summarizeUnseen(messages, ['m2', 'm3', 'm4', 'gone'], ME, lookup as never);
    expect(s).toEqual({ count: 2, mentionsMe: false, authors: ['Ola', 'Kodiak'] });
    messages[2] = msg('m3', { author: { kind: 'user', id: 'u-ola' }, mentions: [{ kind: 'user', id: ME }] });
    expect(summarizeUnseen(messages, ['m2', 'm3'], ME, lookup as never).mentionsMe).toBe(true);
  });

  it('labels counts in Polish and names the authors', () => {
    expect([1, 2, 4, 5, 12, 22, 25].map(newMessagesLabel)).toEqual([
      '1 nowa wiadomość',
      '2 nowe wiadomości',
      '4 nowe wiadomości',
      '5 nowych wiadomości',
      '12 nowych wiadomości',
      '22 nowe wiadomości',
      '25 nowych wiadomości',
    ]);
    expect(jumpLabel({ count: 0, mentionsMe: false, authors: [] })).toBe('Do najnowszych wiadomości');
    expect(jumpLabel({ count: 3, mentionsMe: true, authors: ['Ola', 'Kodiak'] })).toBe('Do najnowszych: 3 nowe wiadomości od: Ola, Kodiak, w tym wzmianka o Tobie');
  });
});

describe('message permalinks (U9)', () => {
  const origin = 'https://hive.example';

  it('recognises links to messages, threads and DM tabs of this app only', () => {
    expect(parsePermalink(`${origin}/chat/${CH}?message=${MSG}`, origin)).toMatchObject({ channelId: CH, messageId: MSG, conversationId: null, search: { message: MSG } });
    expect(parsePermalink(`/chat/${CH}?c=${TAB}&thread=${MSG}`, origin)).toMatchObject({ messageId: MSG, threadId: MSG, conversationId: TAB });
    expect(parsePermalink(`/chat/${CH}?c=${TAB}`, origin)).toMatchObject({ messageId: null, conversationId: TAB });
    expect(parsePermalink(`/chat/${CH}`, origin)).toBeNull();
    expect(parsePermalink(`https://evil.example/chat/${CH}?message=${MSG}`, origin)).toBeNull();
    expect(parsePermalink(`/chat/${CH}?message=not-an-id`, origin)).toBeNull();
    expect(parsePermalink(`/tasks/${CH}?message=${MSG}`, origin)).toBeNull();
  });

  it('treats only links shown as their own address as pills', () => {
    const href = `${origin}/chat/${CH}?message=${MSG}`;
    expect(isBareLink(href, href)).toBe(true);
    expect(isBareLink(href, 'tutaj')).toBe(false);
  });
});

describe('stoppable runs (U1)', () => {
  const agent = { kind: 'agent' as const, id: 'agent-1' };
  it('are streaming agent replies to my turn; moderators may stop any', () => {
    const mine = msg('r1', { author: agent, metadata: { streaming: true, actingUserId: ME } });
    const theirs = msg('r2', { author: agent, metadata: { streaming: true, actingUserId: 'u-ola' } });
    const done = msg('r3', { author: agent, metadata: { streaming: false, actingUserId: ME } });
    expect(stoppableRuns([mine, theirs, done], ME, false).map((m) => m.id)).toEqual(['r1']);
    expect(stoppableRuns([mine, theirs, done], ME, true).map((m) => m.id)).toEqual(['r1', 'r2']);
  });
});
