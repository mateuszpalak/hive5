import { describe, expect, it } from 'vitest';
import { buildAgentPrompt, isOwnerCommand, ReplyAccumulator } from './agent-runner.ts';

describe('ReplyAccumulator', () => {
  it('joins streamed deltas and ignores the duplicate full message', () => {
    const acc = new ReplyAccumulator();
    acc.push({ type: 'text_delta', text: 'Cześć' });
    acc.push({ type: 'text_delta', text: ', już patrzę.' });
    expect(acc.text).toBe('Cześć, już patrzę.');
    acc.push({ type: 'message', text: 'Cześć, już patrzę.' });
    acc.push({ type: 'tool_use', id: '1', name: 'search_knowledge', input: {} });
    acc.push({ type: 'text_delta', text: 'Gotowe.' });
    acc.push({ type: 'message', text: 'Gotowe.' });
    expect(acc.text).toBe('Cześć, już patrzę.\n\nGotowe.');
  });

  it('uses full messages when the provider does not stream', () => {
    const acc = new ReplyAccumulator();
    acc.push({ type: 'message', text: 'A' });
    acc.push({ type: 'message', text: 'B' });
    expect(acc.text).toBe('A\n\nB');
  });

  it('does not duplicate text committed before a tool call', () => {
    const acc = new ReplyAccumulator();
    acc.push({ type: 'text_delta', text: 'Sprawdzam' });
    acc.push({ type: 'tool_use', id: '1', name: 'x', input: {} });
    acc.push({ type: 'message', text: 'Sprawdzam' });
    expect(acc.text).toBe('Sprawdzam');
  });
});

describe('buildAgentPrompt', () => {
  it('includes transcript and trigger without mention markup', () => {
    const p = buildAgentPrompt({
      agentName: 'Reviewer',
      where: 'kanał #dev',
      transcript: '**Ala** (12:00): hej',
      trigger: { authorName: 'Ala', body: '@[Reviewer](agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa) pomóż' },
      inThread: true,
    });
    expect(p).toContain('<transcript>\n**Ala** (12:00): hej\n</transcript>');
    expect(p).toContain('@Reviewer pomóż');
    expect(p).toContain('(w wątku)');
  });
});

describe('isOwnerCommand', () => {
  it('recognises !stop / !reset / !off / !on addressed to an agent, nothing else', () => {
    expect(isOwnerCommand('@[Code Reviewer](agent:3f2b1c9a-1111-4111-8111-111111111111) !stop')).toBe(true);
    expect(isOwnerCommand('@reviewer !on')).toBe(true);
    expect(isOwnerCommand('!RESET.')).toBe(true);
    expect(isOwnerCommand('@reviewer !stop i zrób coś innego')).toBe(false);
    expect(isOwnerCommand('@reviewer zrób to!')).toBe(false);
  });
});
