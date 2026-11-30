import type { Message } from '@hive/contracts';
import { stripMentionMarkup } from './mentions.ts';

export const TRANSCRIPT_TIME_ZONE = 'Europe/Warsaw';

function parts(iso: string, timeZone: string): { date: string; time: string } {
  const d = new Date(iso);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p['year']}-${p['month']}-${p['day']}`, time: `${p['hour']}:${p['minute']}` };
}

export interface TranscriptOptions {
  /** display name for an author key "user:<id>" / "agent:<id>" / "system" */
  nameOf: (author: Message['author']) => string;
  channelName?: string;
  timeZone?: string;
}

/**
 * Render messages as a compact markdown transcript readable by humans and agents:
 *
 *   **Ala** (12:01): content
 *   **Code Reviewer** [agent] (12:02): reply
 *
 * The date is included on the first message and whenever it changes. Deleted messages are
 * skipped; multi-line bodies are indented so the structure survives.
 */
export function renderTranscript(messages: Message[], opts: TranscriptOptions): string {
  const tz = opts.timeZone ?? TRANSCRIPT_TIME_ZONE;
  const lines: string[] = [];
  if (opts.channelName) lines.push(`Conversation in ${opts.channelName}`, '');
  let lastDate = '';
  for (const m of messages) {
    if (m.deletedAt) continue;
    const { date, time } = parts(m.createdAt, tz);
    const stamp = date !== lastDate ? `${date} ${time}` : time;
    lastDate = date;
    const who = opts.nameOf(m.author);
    const tag = m.author.kind === 'agent' ? ' [agent]' : '';
    const files = (m.attachments ?? []).map((a) => a.name);
    const body = stripMentionMarkup(m.body).trim() || (files.length ? '' : '(empty message)');
    const [first, ...rest] = body.split('\n');
    lines.push(`**${who}**${tag} (${stamp}): ${first}`);
    for (const line of rest) lines.push(line ? `    ${line}` : '');
    if (files.length) {
      const note = `📎 ${files.join(', ')}`;
      if (body) lines.push(`    ${note}`);
      else lines[lines.length - 1] = `**${who}**${tag} (${stamp}): ${note}`;
    }
  }
  return lines.join('\n');
}

/** First non-empty line, trimmed to `max` characters — default title for tasks/notes. */
export function suggestTitle(body: string, max = 80): string {
  const line =
    stripMentionMarkup(body)
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
      .find((l) => l.length > 0) ?? '';
  if (!line) return 'Chat conversation';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
