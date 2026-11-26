import type { AgentRunEvent, RunStatus, TokenUsage } from '@hive/contracts';
import type { RateLimitInfo } from './limits.ts';

/**
 * Translates Claude Agent SDK messages (SDKMessage) into provider-neutral AgentRunEvents.
 * Works on loosely typed records on purpose: the SDK's message union evolves quickly and we only
 * read a stable subset (assistant/user content blocks, stream text deltas, result, rate limits).
 */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const ASSISTANT_ERRORS: Record<string, string> = {
  authentication_failed: 'Konto Claude nie jest zalogowane lub logowanie wygasło — połącz je w Ustawieniach → Konta AI.',
  oauth_org_not_allowed: 'Organizacja konta Claude nie pozwala na użycie Claude Code.',
  account_on_hold: 'Konto Claude jest zawieszone.',
  verification_required: 'Konto Claude wymaga weryfikacji.',
  billing_error: 'Problem z płatnościami konta Claude.',
  rate_limit: 'Wyczerpano limit użycia konta Claude — poczekaj na reset limitu.',
  overloaded: 'Claude jest chwilowo przeciążony — spróbuj ponownie za chwilę.',
  model_not_found: 'Wybrany model nie jest dostępny dla tego konta.',
  server_error: 'Błąd po stronie Claude — spróbuj ponownie.',
  max_output_tokens: 'Odpowiedź przekroczyła maksymalną długość.',
};

/** Render an MCP/tool result content into something compact for the transcript. */
export function toolResultOutput(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = content.filter(isRec).map((b) => (b['type'] === 'text' && typeof b['text'] === 'string' ? b['text'] : b['type'] === 'image' ? '[obraz]' : ''));
    return texts.join('\n');
  }
  return content ?? null;
}

export interface MapperCallbacks {
  /** called for rate_limit_event; returns merged limits to emit (or null) */
  onRateLimit?: (info: RateLimitInfo) => AgentRunEvent | null;
}

export class SdkEventMapper {
  sessionId: string | null = null;
  result: string | null = null;
  status: RunStatus = 'running';
  error: string | null = null;
  readonly #cb: MapperCallbacks;
  #errorEmitted = false;

  constructor(cb: MapperCallbacks = {}) {
    this.#cb = cb;
  }

  map(message: unknown): AgentRunEvent[] {
    if (!isRec(message)) return [];
    const sid = message['session_id'];
    if (typeof sid === 'string' && sid) this.sessionId = sid;
    // subagent frames (Task tool) are summarised by their parent tool_result
    if (typeof message['parent_tool_use_id'] === 'string') return [];

    switch (message['type']) {
      case 'stream_event':
        return this.#stream(message['event']);
      case 'assistant':
        return this.#assistant(message);
      case 'user':
        return this.#user(message['message']);
      case 'result':
        return this.#result(message);
      case 'rate_limit_event': {
        const info = message['rate_limit_info'];
        if (!isRec(info) || !this.#cb.onRateLimit) return [];
        const ev = this.#cb.onRateLimit(info as RateLimitInfo);
        return ev ? [ev] : [];
      }
      default:
        return [];
    }
  }

  #stream(event: unknown): AgentRunEvent[] {
    if (!isRec(event)) return [];
    if (event['type'] === 'content_block_delta' && isRec(event['delta'])) {
      const d = event['delta'];
      if (d['type'] === 'text_delta' && typeof d['text'] === 'string' && d['text']) {
        return [{ type: 'text_delta', text: d['text'] }];
      }
    }
    return [];
  }

  #assistant(message: Rec): AgentRunEvent[] {
    const out: AgentRunEvent[] = [];
    const err = message['error'];
    const inner = message['message'];
    const content = isRec(inner) && Array.isArray(inner['content']) ? inner['content'] : [];
    const texts: string[] = [];
    for (const block of content) {
      if (!isRec(block)) continue;
      if (block['type'] === 'text' && typeof block['text'] === 'string') texts.push(block['text']);
      else if (block['type'] === 'thinking' && typeof block['thinking'] === 'string' && block['thinking']) out.push({ type: 'thinking', text: block['thinking'] });
      else if (block['type'] === 'tool_use' && typeof block['id'] === 'string')
        out.push({ type: 'tool_use', id: block['id'], name: String(block['name'] ?? ''), input: block['input'] ?? {} });
    }
    const text = texts.join('');
    if (typeof err === 'string' && err !== 'unknown') {
      const msg = ASSISTANT_ERRORS[err] ?? (text || `Błąd Claude: ${err}`);
      this.error = msg;
      this.#errorEmitted = true;
      out.push({ type: 'error', message: msg });
      return out;
    }
    // full text of the assistant message (replaces streamed deltas in the UI)
    if (text.trim()) out.unshift({ type: 'message', text });
    return out;
  }

  #user(inner: unknown): AgentRunEvent[] {
    if (!isRec(inner) || !Array.isArray(inner['content'])) return [];
    const out: AgentRunEvent[] = [];
    for (const block of inner['content']) {
      if (!isRec(block) || block['type'] !== 'tool_result' || typeof block['tool_use_id'] !== 'string') continue;
      out.push({ type: 'tool_result', id: block['tool_use_id'], output: toolResultOutput(block['content']), isError: block['is_error'] === true });
    }
    return out;
  }

  #result(message: Rec): AgentRunEvent[] {
    const out: AgentRunEvent[] = [];
    const u = isRec(message['usage']) ? message['usage'] : {};
    const usage: TokenUsage = {
      inputTokens: num(u['input_tokens']),
      outputTokens: num(u['output_tokens']),
      cacheReadTokens: num(u['cache_read_input_tokens']),
      cacheWriteTokens: num(u['cache_creation_input_tokens']),
      costUsd: num(message['total_cost_usd']),
    };
    out.push({ type: 'usage', usage });
    const subtype = message['subtype'];
    if (subtype === 'success' && message['is_error'] !== true) {
      this.result = typeof message['result'] === 'string' ? message['result'] : this.result;
      this.status = 'succeeded';
    } else {
      const errors = Array.isArray(message['errors']) ? message['errors'].filter((e): e is string => typeof e === 'string') : [];
      const reason =
        subtype === 'error_max_turns'
          ? 'Agent przekroczył maksymalną liczbę kroków.'
          : subtype === 'error_max_budget_usd'
            ? 'Agent przekroczył budżet.'
            : (this.error ?? (errors.join('; ') || (typeof message['result'] === 'string' && message['result']) || 'Uruchomienie agenta nie powiodło się.'));
      this.status = 'failed';
      this.error = reason;
      if (!this.#errorEmitted) out.push({ type: 'error', message: reason });
      this.#errorEmitted = true;
    }
    return out;
  }
}
