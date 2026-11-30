import { describe, expect, it } from 'vitest';
import type { Message } from '@hive/contracts';
import { renderTranscript, suggestTitle } from './transcript.ts';

const U = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function msg(partial: Partial<Message>): Message {
  return {
    id: crypto.randomUUID(),
    channelId: 'c',
    threadId: null,
    author: { kind: 'user', id: U },
    body: '',
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: '2026-11-26T11:01:00.000Z',
    ...partial,
  };
}

describe('renderTranscript', () => {
  const nameOf = (a: Message['author']) => (a.kind === 'user' ? 'Ala' : a.kind === 'agent' ? 'Reviewer' : 'Hive5');

  it('renders names, agent tag, local time and date changes', () => {
    const md = renderTranscript(
      [
        msg({ body: `Hey @[Reviewer](agent:${A}) look\nsecond line` }),
        msg({ author: { kind: 'agent', id: A }, body: 'OK', createdAt: '2026-11-26T11:02:00.000Z' }),
        msg({ body: 'deleted', deletedAt: '2026-11-26T11:03:00.000Z' }),
        msg({ body: 'tomorrow', createdAt: '2026-11-27T08:00:00.000Z' }),
      ],
      { nameOf, channelName: '#general' },
    );
    expect(md).toBe(
      ['Conversation in #general', '', '**Ala** (2026-11-26 12:01): Hey @Reviewer look', '    second line', '**Reviewer** [agent] (12:02): OK', '**Ala** (2026-11-27 09:00): tomorrow'].join('\n'),
    );
  });
});

describe('suggestTitle', () => {
  it('uses the first meaningful line', () => {
    expect(suggestTitle('\n# Login bug\ndetails')).toBe('Login bug');
    expect(suggestTitle('   ')).toBe('Chat conversation');
    expect(suggestTitle('a'.repeat(100), 10)).toBe('aaaaaaaaa…');
  });
});
