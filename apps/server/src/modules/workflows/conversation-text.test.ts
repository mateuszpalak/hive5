import { describe, expect, it } from 'vitest';
import { conversationTexts, HIDDEN_CONVERSATION, hideConversation } from './conversation-text.ts';

const text = '**Ala**: secret\n**Bob**: "yes"\n';

describe('the conversation of a task in a workflow run (D197)', () => {
  it('is found in the task and in the event that started the run', () => {
    expect(conversationTexts({ task: { transcript: text, context: { conversation: { transcript: text } } }, transcript: text })).toEqual([text]);
    expect(conversationTexts({ trigger: { task: { context: { conversation: { transcript: 'other' } } } } })).toEqual(['other']);
    expect(conversationTexts({ transcript: 'typed in by the starter', task: { transcript: ' ' } })).toEqual([]);
  });

  it('is replaced wherever a step quotes it, also trimmed or as JSON', () => {
    const step = { instruction: `PRD\n${text.trim()}!`, params: [JSON.stringify({ text })], count: 1, none: null };
    const hidden = hideConversation(step, [text]);
    expect(JSON.stringify(hidden)).not.toContain('secret');
    expect(hidden).toMatchObject({ instruction: `PRD\n${HIDDEN_CONVERSATION}!`, count: 1, none: null });
    expect(hideConversation(step, [])).toBe(step);
  });
});
