import { describe, expect, it } from 'vitest';
import { withoutConversationTranscripts } from './tasks.ts';

describe('withoutConversationTranscripts', () => {
  it('drops the transcript of a conversation at any depth and keeps the rest', () => {
    const conversation = { channelId: 'c', messageId: 'm', threadId: null };
    const stored = {
      conversation: { ...conversation, transcript: 'secret' },
      trigger: { tasks: [{ context: { conversation: { ...conversation, transcript: 'secret' } } }] },
      transcript: 'own',
      n: null,
    };
    expect(withoutConversationTranscripts(stored)).toEqual({ conversation, trigger: { tasks: [{ context: { conversation } }] }, transcript: 'own', n: null });
  });
});
