import { diffLines } from 'diff';
import type { AgentActivityRow } from '@hive/contracts';
import { pretty } from './format';
import type { TranscriptItem } from './transcript';

export type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;
export type ToolInputKind = 'command' | 'file' | 'change' | 'content' | 'input';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (input: Rec, keys: readonly string[]) => Object.keys(input).every((k) => keys.includes(k));

function changeText(before: string, after: string): string {
  return diffLines(before, after)
    .flatMap((part) => {
      const sign = part.added ? '+' : part.removed ? '-' : ' ';
      return part.value
        .replace(/\n$/, '')
        .split('\n')
        .map((line) => `${sign} ${line}`);
    })
    .join('\n');
}

export function readableInput(input: unknown): { kind: ToolInputKind; text: string } {
  if (isRec(input)) {
    const { command, file_path: file, old_string: before, new_string: after, content } = input;
    if (typeof command === 'string' && hasOnly(input, ['command', 'description'])) return { kind: 'command', text: command };
    if (typeof file === 'string') {
      if (hasOnly(input, ['file_path'])) return { kind: 'file', text: file };
      if (typeof before === 'string' && typeof after === 'string' && input['replace_all'] !== true && hasOnly(input, ['file_path', 'old_string', 'new_string', 'replace_all']))
        return { kind: 'change', text: changeText(before, after) };
      if (typeof content === 'string' && hasOnly(input, ['file_path', 'content'])) return { kind: 'content', text: content };
    }
  }
  return { kind: 'input', text: pretty(input) };
}

export function readableOutput(output: unknown): string {
  if (output === null || output === undefined) return '';
  if (Array.isArray(output) && output.length > 0) {
    const texts = output.map((block: unknown) => (isRec(block) && block['type'] === 'text' && typeof block['text'] === 'string' ? block['text'] : null));
    if (texts.every((text) => text !== null)) return texts.join('\n');
  }
  return pretty(output);
}

export function toolsByRow(rows: readonly AgentActivityRow[], items: readonly TranscriptItem[]): ReadonlyMap<string, ToolItem> {
  const calls = new Map<string, ToolItem[]>();
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    const sameId = calls.get(item.id);
    if (sameId) sameId.push(item);
    else calls.set(item.id, [item]);
  }
  const out = new Map<string, ToolItem>();
  for (const row of rows) {
    const tool = row.rawRef.toolUseId ? calls.get(row.rawRef.toolUseId)?.shift() : undefined;
    if (tool) out.set(row.id, tool);
  }
  return out;
}
