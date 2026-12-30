const QUOTED_DATA_TAGS = [
  'transcript',
  'task_description',
  'task_conversation',
  'task_comments',
  'pull_request_feedback',
  'work_stream_goal',
  'work_stream_plan',
  'work_stream_started',
  'work_stream_change',
  'work_stream_task',
  'work_stream_finished',
] as const;
export type QuotedDataTag = (typeof QUOTED_DATA_TAGS)[number];

const MAX_NAME_LENGTH = 80;
const UNUSUAL_LINE_BREAK = /\r\n?|[\v\f\u0085\u2028\u2029]/g;
const DELIMITER_START = new RegExp(`<(?=[\\s\\p{Cf}/]*(?:${QUOTED_DATA_TAGS.join('|')})(?![a-z0-9_]))`, 'giu');
const MESSAGE_HEADER_START = /^([^\S\n]*(?:\p{Cf}[^\S\n]*)*)\*\*(?=[^\n]{1,200}?\*\*[^\n]{0,20}?\((?:\d{4}-\d{2}-\d{2} )?\d{1,2}:\d{2}\))/gmu;

export function neutralizeDelimiters(text: string): string {
  return text.replace(UNUSUAL_LINE_BREAK, '\n').replace(DELIMITER_START, '&lt;');
}

export function neutralizeMessageBody(text: string): string {
  return neutralizeDelimiters(text).replace(MESSAGE_HEADER_START, '$1\\*\\*');
}

export function promptLine(text: string): string {
  return neutralizeDelimiters(text).replace(/\s+/g, ' ').trim();
}

export function promptName(name: string): string {
  const plain = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}*<>[\]`]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, MAX_NAME_LENGTH).trim() || 'Unnamed';
}

export function quotedData(tag: QuotedDataTag, text: string): string {
  return `<${tag}>\n${neutralizeDelimiters(text)}\n</${tag}>`;
}
