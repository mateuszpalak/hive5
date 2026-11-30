import type { AgentRunEvent, ProviderLimits, ProviderLimitWindow, RunStatus, TokenUsage } from '@hive/contracts';
import { asRec, redact, type RpcNotification } from './rpc.ts';

/**
 * Maps `codex app-server` notifications of one turn onto Hive5 run events (the same event model
 * Claude runs use, so the work block, approvals and usage accounting need no Codex special case):
 *
 * | Codex                                   | Hive5                                              |
 * |-----------------------------------------|----------------------------------------------------|
 * | item/agentMessage/delta                 | text_delta                                         |
 * | item/completed agentMessage             | message (the last one is the turn result)          |
 * | item/completed reasoning                | thinking (summary)                                 |
 * | item/started commandExecution           | tool_use `Bash` {command, cwd}                     |
 * | item/started fileChange                 | tool_use `Edit`/`Write` {file_path, files, changes}|
 * | item/started mcpToolCall                | tool_use `mcp__<server>__<tool>`                   |
 * | item/started dynamicToolCall            | tool_use `mcp__hive__<tool>` (Hive5 tools)         |
 * | item/started webSearch                  | tool_use `WebSearch`                               |
 * | item/completed (the above)              | tool_result {output, isError}                      |
 * | thread/tokenUsage/updated               | summed per turn → usage (at the end of the turn)   |
 * | account/rateLimits/updated              | rate_limit (five_hour / seven_day)                 |
 * | error (willRetry=false), turn/completed | error, then done                                   |
 *
 * Tool names follow Claude Code's (Bash, Edit, Write, WebSearch, mcp__…), so the approval risk
 * rules (`approvalRisk`) and the work block icons apply unchanged.
 */

type Rec = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const MAX_OUTPUT = 20_000;

function clip(text: string, max = MAX_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} characters truncated)` : text;
}

export interface FileChangeSummary {
  path: string;
  kind: 'add' | 'delete' | 'update';
}

export function fileChanges(item: Rec): FileChangeSummary[] {
  const list = Array.isArray(item['changes']) ? item['changes'] : [];
  return list.map((c) => {
    const rec = asRec(c);
    const kind = str(asRec(rec['kind'])['type']) || str(rec['kind']);
    return { path: str(rec['path']), kind: kind === 'add' || kind === 'delete' ? kind : 'update' };
  });
}

/** Hive5 tool name + input of a Codex item that is a tool call (null: not a tool call). */
export function toolCallOf(item: Rec): { name: string; input: Rec } | null {
  switch (item['type']) {
    case 'commandExecution':
      return { name: 'Bash', input: { command: str(item['command']), cwd: str(item['cwd']) } };
    case 'fileChange': {
      const changes = fileChanges(item);
      const allNew = changes.length > 0 && changes.every((c) => c.kind === 'add');
      return { name: allNew ? 'Write' : 'Edit', input: { file_path: changes[0]?.path ?? '', files: changes.map((c) => c.path), changes } };
    }
    case 'mcpToolCall':
      return { name: `mcp__${str(item['server']) || 'mcp'}__${str(item['tool'])}`, input: asRec(item['arguments']) };
    case 'dynamicToolCall':
      return { name: `mcp__hive__${str(item['tool'])}`, input: asRec(item['arguments']) };
    case 'webSearch':
      return { name: 'WebSearch', input: { query: str(item['query']) } };
    default:
      return null;
  }
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => {
      const rec = asRec(c);
      return str(rec['text']) || (rec['type'] === 'image' || rec['type'] === 'inputImage' ? '[obraz]' : '');
    })
    .filter(Boolean)
    .join('\n');
}

function toolResultOf(item: Rec): { output: string; isError: boolean } | null {
  switch (item['type']) {
    case 'commandExecution': {
      const status = str(item['status']);
      const exit = typeof item['exitCode'] === 'number' ? item['exitCode'] : null;
      const out = str(item['aggregatedOutput']);
      const declined = status === 'declined';
      return { output: clip(declined ? 'Command declined.' : out || (exit !== null ? `(exit code ${exit})` : '')), isError: declined || status === 'failed' || (exit !== null && exit !== 0) };
    }
    case 'fileChange': {
      const status = str(item['status']);
      const sign = { add: 'A', delete: 'D', update: 'M' } as const;
      const lines = fileChanges(item).map((c) => `${sign[c.kind]} ${c.path}`);
      return { output: status === 'declined' ? 'Change declined.' : lines.join('\n'), isError: status !== 'completed' };
    }
    case 'mcpToolCall': {
      const error = asRec(item['error']);
      if (str(error['message'])) return { output: clip(str(error['message'])), isError: true };
      return { output: clip(contentText(asRec(item['result'])['content'])), isError: false };
    }
    case 'dynamicToolCall':
      return { output: clip(contentText(item['contentItems'])), isError: item['success'] === false };
    case 'webSearch':
      return { output: '', isError: false };
    default:
      return null;
  }
}

const WINDOWS: { minutes: number; id: string; label: string }[] = [
  { minutes: 300, id: 'five_hour', label: 'Session (5 hours)' },
  { minutes: 10080, id: 'seven_day', label: 'Week' },
];

/** windows Hive5 shows for Codex even when Codex reported nothing ("unknown", never 0 %) */
export function unknownLimits(fetchedAt = new Date().toISOString()): ProviderLimits {
  return { provider: 'codex', windows: WINDOWS.map((w) => ({ id: w.id, label: w.label, usedPercent: null, resetsAt: null })), fetchedAt, stale: false };
}

/**
 * Codex rate-limit snapshot (`account/rateLimits/read` → `rateLimits`, or the sparse
 * `account/rateLimits/updated`) → Hive5 windows. `primary` / `secondary` are matched by their
 * duration (300 min → five_hour, 10080 min → seven_day); a window Codex does not report stays
 * unknown (`usedPercent: null`). `prev` keeps values a sparse update leaves out.
 */
export function normalizeRateLimits(snapshot: unknown, prev: ProviderLimits | null = null, fetchedAt = new Date().toISOString()): ProviderLimits {
  const snap = asRec(snapshot);
  const byId = new Map<string, ProviderLimitWindow>((prev ?? unknownLimits(fetchedAt)).windows.map((w) => [w.id, w]));
  for (const key of ['primary', 'secondary'] as const) {
    const w = asRec(snap[key]);
    if (typeof w['usedPercent'] !== 'number') continue;
    const minutes = typeof w['windowDurationMins'] === 'number' ? w['windowDurationMins'] : key === 'primary' ? 300 : 10080;
    const def = WINDOWS.find((x) => x.minutes === minutes) ?? { id: `window_${minutes}`, label: minutes % 1440 === 0 ? `Window ${minutes / 1440} days` : `Window ${Math.round(minutes / 60)} h`, minutes };
    const resets = typeof w['resetsAt'] === 'number' ? new Date(w['resetsAt'] * 1000).toISOString() : null;
    byId.set(def.id, { id: def.id, label: def.label, usedPercent: Math.max(0, Math.min(100, w['usedPercent'])), resetsAt: resets });
  }
  return { provider: 'codex', windows: [...byId.values()], fetchedAt, stale: false };
}

/** Codex token usage (`TokenUsageBreakdown`) → Hive5 usage; cached input is reported apart (as Claude's). */
export function toTokenUsage(b: unknown): TokenUsage {
  const r = asRec(b);
  const cached = num(r['cachedInputTokens']);
  return {
    inputTokens: Math.max(0, num(r['inputTokens']) - cached),
    outputTokens: num(r['outputTokens']),
    cacheReadTokens: cached,
    cacheWriteTokens: num(r['cacheWriteInputTokens']),
  };
}

function addUsage(a: TokenUsage | null, b: TokenUsage): TokenUsage {
  if (!a) return b;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0),
    cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0),
  };
}

/** Message of a failed turn (`TurnError`) */
export function turnErrorMessage(error: unknown): string {
  const e = asRec(error);
  const info = e['codexErrorInfo'];
  const kind = typeof info === 'string' ? info : (Object.keys(asRec(info))[0] ?? '');
  const base = redact(str(e['message'])).slice(0, 800);
  switch (kind) {
    case 'usageLimitExceeded':
      return `The Codex plan limit is used up${base ? ` (${base})` : ''}.`;
    case 'unauthorized':
      return 'Codex: the login has expired; connect the account again in Settings → AI accounts.';
    case 'contextWindowExceeded':
      return "Codex: the conversation exceeded the model's context window.";
    default:
      return base ? `Codex error: ${base}` : 'Codex ended the turn with an error.';
  }
}

export class CodexTurnMapper {
  readonly #onRateLimit: (snapshot: unknown) => ProviderLimits | null;
  /** items of the turn by id (approvals refer to them) */
  readonly items = new Map<string, Rec>();
  turnId: string | null = null;
  result: string | null = null;
  usage: TokenUsage | null = null;
  error: string | null = null;
  status: RunStatus = 'running';
  completed = false;

  constructor(opts: { onRateLimit?: (snapshot: unknown) => ProviderLimits | null } = {}) {
    this.#onRateLimit = opts.onRateLimit ?? (() => null);
  }

  /** notifications of another turn (a steer racing the end, a late item) are ignored */
  #ours(params: Rec): boolean {
    const t = params['turnId'];
    return this.turnId === null || typeof t !== 'string' || t === this.turnId;
  }

  map(n: RpcNotification): AgentRunEvent[] {
    const p = n.params;
    switch (n.method) {
      case 'turn/started': {
        const id = str(asRec(p['turn'])['id']);
        if (id && !this.turnId) this.turnId = id;
        return [];
      }
      case 'item/agentMessage/delta': {
        if (!this.#ours(p)) return [];
        const delta = str(p['delta']);
        if (!delta) return [];
        return [{ type: 'text_delta', text: delta }];
      }
      case 'item/started': {
        if (!this.#ours(p)) return [];
        const item = asRec(p['item']);
        const id = str(item['id']);
        if (id) this.items.set(id, item);
        const call = toolCallOf(item);
        return call ? [{ type: 'tool_use', id, name: call.name, input: call.input }] : [];
      }
      case 'item/completed': {
        if (!this.#ours(p)) return [];
        const item = asRec(p['item']);
        const id = str(item['id']);
        if (id) this.items.set(id, item);
        if (item['type'] === 'agentMessage') {
          const text = str(item['text']);
          if (!text) return [];
          this.result = text;
          return [{ type: 'message', text }];
        }
        if (item['type'] === 'reasoning') {
          const summary = Array.isArray(item['summary']) ? item['summary'].map(str).filter(Boolean).join('\n\n') : '';
          return summary ? [{ type: 'thinking', text: summary }] : [];
        }
        const res = toolResultOf(item);
        return res ? [{ type: 'tool_result', id, output: res.output, isError: res.isError }] : [];
      }
      case 'thread/tokenUsage/updated': {
        if (!this.#ours(p)) return [];
        this.usage = addUsage(this.usage, toTokenUsage(asRec(p['tokenUsage'])['last']));
        return [];
      }
      case 'account/rateLimits/updated': {
        const limits = this.#onRateLimit(p['rateLimits']);
        return limits ? [{ type: 'rate_limit', limits }] : [];
      }
      case 'error': {
        if (!this.#ours(p)) return [];
        const message = turnErrorMessage(p['error']);
        if (p['willRetry'] === true) return [{ type: 'thinking', text: `${message} Codex is retrying…` }];
        this.error = message;
        return [];
      }
      case 'turn/completed': {
        const turn = asRec(p['turn']);
        if (this.turnId && str(turn['id']) && str(turn['id']) !== this.turnId) return [];
        this.completed = true;
        const status = str(turn['status']);
        if (status === 'completed') this.status = 'succeeded';
        else if (status === 'interrupted') this.status = 'cancelled';
        else {
          this.status = 'failed';
          this.error = turn['error'] ? turnErrorMessage(turn['error']) : (this.error ?? 'Codex ended the turn with an error.');
        }
        const out: AgentRunEvent[] = [];
        if (this.status === 'failed' && this.error) out.push({ type: 'error', message: this.error });
        if (this.usage) out.push({ type: 'usage', usage: this.usage });
        return out;
      }
      default:
        return [];
    }
  }
}
