import type { AgentRunEvent, ProviderLimits, RunStatus, TokenUsage } from '@hive/contracts';

/** Rendered items of a run transcript, built from the provider-neutral run events. */
export type TranscriptItem =
  | { kind: 'text'; key: string; text: string; streaming: boolean }
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'tool'; key: string; id: string; name: string; input: unknown; output: unknown; isError: boolean; done: boolean }
  | { kind: 'approval'; key: string; requestId: string; title: string; detail: string }
  /** PLQ-428: allowed without asking by a permission rule */
  /** PLQ-428 a rule or (PLQ-430) the run's autonomy level allowed the call without asking */
  | { kind: 'auto_allowed'; key: string; requestId: string; title: string; rule: string; via: 'rule' | 'autonomy'; source: string | null }
  | { kind: 'error'; key: string; message: string }
  | { kind: 'steer'; key: string; text: string; author: string | null }
  | { kind: 'done'; key: string; status: RunStatus };

export interface Transcript {
  items: TranscriptItem[];
  status: RunStatus | null;
  usage: TokenUsage | null;
  limits: ProviderLimits | null;
}

export function buildTranscript(events: readonly AgentRunEvent[]): Transcript {
  const items: TranscriptItem[] = [];
  let status: RunStatus | null = null;
  let usage: TokenUsage | null = null;
  let limits: ProviderLimits | null = null;
  const tools = new Map<string, Extract<TranscriptItem, { kind: 'tool' }>>();
  const key = () => `i${items.length}`;
  const last = () => items.at(-1);
  const settleStreaming = () => {
    const l = last();
    if (l?.kind === 'text' && l.streaming) l.streaming = false;
  };

  for (const ev of events) {
    switch (ev.type) {
      case 'text_delta': {
        const l = last();
        if (l?.kind === 'text' && l.streaming) l.text += ev.text;
        else items.push({ kind: 'text', key: key(), text: ev.text, streaming: true });
        break;
      }
      case 'message': {
        const l = last();
        if (l?.kind === 'text' && l.streaming) {
          l.text = ev.text;
          l.streaming = false;
        } else items.push({ kind: 'text', key: key(), text: ev.text, streaming: false });
        break;
      }
      case 'thinking':
        settleStreaming();
        items.push({ kind: 'thinking', key: key(), text: ev.text });
        break;
      case 'tool_use': {
        settleStreaming();
        const item: Extract<TranscriptItem, { kind: 'tool' }> = { kind: 'tool', key: key(), id: ev.id, name: ev.name, input: ev.input, output: null, isError: false, done: false };
        tools.set(ev.id, item);
        items.push(item);
        break;
      }
      case 'tool_result': {
        const item = tools.get(ev.id);
        if (item) {
          item.output = ev.output;
          item.isError = ev.isError;
          item.done = true;
        }
        break;
      }
      case 'approval_request':
        settleStreaming();
        items.push({ kind: 'approval', key: key(), requestId: ev.requestId, title: ev.title, detail: ev.detail ?? '' });
        break;
      case 'approval_auto':
        settleStreaming();
        items.push({ kind: 'auto_allowed', key: key(), requestId: ev.requestId, title: ev.title, rule: ev.rule, via: ev.via === 'autonomy' ? 'autonomy' : 'rule', source: ev.source ?? null });
        break;
      case 'user_message':
        settleStreaming();
        items.push({ kind: 'steer', key: key(), text: ev.text, author: ev.authorName ?? null });
        break;
      case 'error':
        settleStreaming();
        if (!items.some((i) => i.kind === 'error' && i.message === ev.message)) items.push({ kind: 'error', key: key(), message: ev.message });
        break;
      case 'status':
        status = ev.status;
        break;
      case 'usage':
        usage = ev.usage;
        break;
      case 'rate_limit':
        limits = ev.limits;
        break;
      case 'done':
        settleStreaming();
        status = ev.status;
        for (const t of tools.values()) t.done = true;
        items.push({ kind: 'done', key: key(), status: ev.status });
        break;
    }
  }
  return { items, status, usage, limits };
}

/**
 * Combine the persisted transcript (fetched once) with live WS events. Live events that arrived
 * before the fetch completed may already be persisted: leading live events equal to one of the
 * last persisted events are dropped (text deltas are never persisted and are always kept).
 */
export function mergeEvents(persisted: readonly AgentRunEvent[], live: readonly AgentRunEvent[]): AgentRunEvent[] {
  // a finished run's persisted transcript is complete
  if (live.length === 0 || persisted.at(-1)?.type === 'done') return [...persisted];
  const tail = new Set(persisted.slice(-50).map((e) => JSON.stringify(e)));
  const out = [...persisted];
  let overlapping = true;
  for (const ev of live) {
    if (overlapping && ev.type !== 'text_delta') {
      if (tail.has(JSON.stringify(ev))) continue;
      overlapping = false;
    }
    out.push(ev);
  }
  return out;
}

/** `mcp__hive__search_knowledge` → { name: 'search_knowledge', server: 'hive' } */
export function splitToolName(name: string): { name: string; server: string | null } {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { name: m[2]!, server: m[1]! } : { name, server: null };
}
