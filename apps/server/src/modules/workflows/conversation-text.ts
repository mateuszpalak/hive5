import type { JsonObject } from '@hive/contracts';
import type { StepRow } from './types.ts';

export const HIDDEN_CONVERSATION = '[The conversation of the task is not shown here]';

export function conversationTexts(context: JsonObject): string[] {
  const texts = new Set<string>();
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) return value.forEach((v) => visit(v, ''));
    if (!value || typeof value !== 'object') return;
    const transcript = 'transcript' in value && (key === 'conversation' || key === 'task') ? value.transcript : null;
    if (typeof transcript === 'string' && transcript.trim()) texts.add(transcript);
    for (const [k, v] of Object.entries(value)) visit(v, k);
  };
  visit(context, '');
  return [...texts];
}

export function hideConversation<T>(value: T, texts: readonly string[]): T {
  if (!texts.length) return value;
  if (typeof value === 'string') {
    return texts.reduce<string>((s, text) => {
      const trimmed = text.trim();
      return s.replaceAll(text, HIDDEN_CONVERSATION).replaceAll(trimmed, HIDDEN_CONVERSATION).replaceAll(JSON.stringify(trimmed).slice(1, -1), HIDDEN_CONVERSATION);
    }, value) as T;
  }
  if (Array.isArray(value)) return value.map((v) => hideConversation<unknown>(v, texts)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideConversation<unknown>(v, texts)])) as T;
}

export function hideInStep(step: StepRow, texts: readonly string[]): Pick<StepRow, 'input' | 'output' | 'log' | 'error'> {
  const { input, output, log, error } = step;
  return hideConversation({ input, output, log, error }, texts);
}
