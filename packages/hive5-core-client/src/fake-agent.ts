import { randomUUID } from 'node:crypto';
import { CORE_ERROR, type CoreApproval, type CoreEventMap, type CoreMethods, type CoreSession, type SessionSendMode, type SessionStartParams } from './protocol.ts';
import { clone, now, RpcFailure, type FakeState } from './fake-state.ts';
import { exitTerminal, termInput } from './fake-terminal.ts';
import type { FakeTurnContext, FakeTurnOutcome, PendingApproval, SessionState } from './fake-types.ts';
import { optionalErrorMessage, toError } from '@hive/contracts';

type TurnMode = SessionSendMode | 'start' | 'recovery';
type ApprovalAnswer = { decision: 'allow' | 'deny'; message: string | null };

const DENIED_ENV = new Set(['DATABASE_URL', 'SESSION_SECRET', 'GOOGLE_CLIENT_SECRET', 'HIVE_SECRETS_FILE', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS']);

function checkStart(st: FakeState, p: SessionStartParams): void {
  if (typeof p.cwd !== 'string' || !p.cwd.startsWith('/')) throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_cwd', 'cwd must be an absolute path');
  if (st.opts.workspaceRoots.length && !st.opts.workspaceRoots.some((root) => p.cwd === root || p.cwd.startsWith(`${root.replace(/\/$/, '')}/`)))
    throw new RpcFailure(CORE_ERROR.forbiddenPath, 'cwd_forbidden', 'The working directory is outside the allowed directories');
  for (const key of Object.keys(p.env ?? {}))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || DENIED_ENV.has(key)) throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_env', `Environment variable not allowed: ${key}`);
  const alive = [...st.sessions.values()].filter((s) => s.session.lifecycle !== 'exited').length;
  if (alive >= st.opts.maxSessions) throw new RpcFailure(CORE_ERROR.limit, 'max_sessions', 'Session limit reached');
  if (p.kind !== 'agent' && p.kind !== 'terminal') throw new RpcFailure(CORE_ERROR.invalidParams, 'invalid_kind', 'kind must be agent or terminal');
}

function newSession(st: FakeState, p: SessionStartParams): CoreSession {
  const ts = now();
  return {
    id: `s_${randomUUID()}`,
    kind: p.kind,
    name: p.name ?? null,
    labels: { ...(p.labels ?? {}) },
    status: 'idle',
    statusReason: null,
    lifecycle: 'running',
    cwd: p.cwd,
    pid: 10_000 + st.sessions.size,
    createdAt: ts,
    updatedAt: ts,
    endedAt: null,
    lastSeq: 0,
    isolation: { uid: null, sandbox: 'none', envKeys: Object.keys(p.env ?? {}).sort(), cgroup: 'none' },
    pendingApprovals: [],
    agent:
      p.kind === 'agent'
        ? {
            model: p.agent.model ?? null,
            permissionMode: p.agent.permissionMode,
            claudeSessionId: p.agent.resume ?? null,
            turns: 0,
            turnInProgress: false,
            queued: 0,
            usage: null,
            lastResult: null,
            lastError: null,
          }
        : null,
    terminal: p.kind === 'terminal' ? { command: p.terminal?.command ?? ['sh'], cols: p.terminal?.cols ?? 80, rows: p.terminal?.rows ?? 24, title: null, exitCode: null, controller: null } : null,
  };
}

export function startSession(st: FakeState, p: SessionStartParams): { result: CoreMethods['session.start']['result']; after?: () => void } {
  if (p.idempotencyKey) {
    const existing = [...st.sessions.values()].find((s) => s.idempotencyKey === p.idempotencyKey);
    if (existing) return { result: { session: clone(existing.session), created: false } };
  }
  checkStart(st, p);
  const session = newSession(st, p);
  const state: SessionState = {
    session,
    agent: p.kind === 'agent' ? { abort: null, steers: [], steerWaiters: [], queue: [], approvals: new Map(), recoveryPrompt: p.agent.recoveryPrompt ?? null, running: null } : null,
    terminal: p.kind === 'terminal' ? { lines: [], current: '$ ', outputSeq: 0, exited: false } : null,
    idempotencyKey: p.idempotencyKey ?? null,
  };
  st.sessions.set(session.id, state);
  st.event(state, 'session.created', { session: clone(session) });
  const prompt = p.kind === 'agent' ? p.agent.prompt : undefined;
  return {
    result: { session: clone(session), created: true },
    after: () => {
      if (prompt) startTurn(st, state, prompt, 'start');
    },
  };
}

export function sendToSession(st: FakeState, p: Record<string, unknown>): { result: CoreMethods['session.send']['result']; after?: () => void } {
  const s = st.get(p);
  const text = String(p['text'] ?? '');
  if (s.session.lifecycle === 'exited') throw new RpcFailure(CORE_ERROR.invalidState, 'session_exited', 'The session has exited');
  if (s.terminal) {
    termInput(st, s, text + (p['enter'] === true ? '\r' : ''));
    return { result: { session: clone(s.session), turn: null, queued: false } };
  }
  const a = s.agent!;
  const mode = (p['mode'] as SessionSendMode | undefined) ?? 'steer';
  const busy = s.session.agent!.turnInProgress;
  if (!busy) {
    const turn = s.session.agent!.turns + 1;
    return { result: { session: clone(s.session), turn, queued: false }, after: () => startTurn(st, s, text, mode) };
  }
  if (mode === 'queue') {
    a.queue.push({ text, mode });
    s.session.agent!.queued = a.queue.length;
    return { result: { session: clone(s.session), turn: null, queued: true } };
  }
  if (mode === 'interrupt') {
    a.queue.unshift({ text, mode });
    s.session.agent!.queued = a.queue.length;
    a.abort?.abort(new Error('interrupted by send'));
    return { result: { session: clone(s.session), turn: null, queued: true } };
  }
  a.steers.push(text);
  const waiter = a.steerWaiters.shift();
  waiter?.(text);
  return { result: { session: clone(s.session), turn: s.session.agent!.turns, queued: false } };
}

function turnContext(st: FakeState, s: SessionState, turn: number, input: string, mode: TurnMode, signal: AbortSignal): FakeTurnContext {
  const a = s.agent!;
  return {
    session: s.session,
    turn,
    input,
    mode,
    signal,
    emit: (event) => {
      if (!signal.aborted) st.event(s, 'agent.event', { turn, event });
    },
    text: (text) => {
      if (signal.aborted) return;
      st.event(s, 'agent.event', { turn, event: { type: 'text_delta', text } });
      st.event(s, 'agent.event', { turn, event: { type: 'message', text } });
    },
    requestApproval: (req) => requestApproval(st, s, req, signal),
    steers: a.steers,
    nextSteer: () =>
      new Promise<string>((resolve, reject) => {
        if (signal.aborted) return reject(toError(signal.reason));
        a.steerWaiters.push(resolve);
        signal.addEventListener('abort', () => reject(toError(signal.reason)), { once: true });
      }),
    sleep: (ms) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(toError(signal.reason));
          },
          { once: true },
        );
      }),
  };
}

function turnStatus(signal: AbortSignal, failure: string | null, outcome: FakeTurnOutcome | void): CoreEventMap['agent.turn.finished']['status'] {
  if (signal.aborted) {
    const reason = optionalErrorMessage(signal.reason) ?? 'interrupted';
    return reason === 'daemon restart' ? 'interrupted' : 'cancelled';
  }
  return failure || outcome?.status === 'failed' ? 'failed' : 'succeeded';
}

function turnError(status: CoreEventMap['agent.turn.finished']['status'], failure: string | null, outcome: FakeTurnOutcome | void): string | null {
  if (status === 'failed') return failure ?? outcome?.error ?? 'The turn failed';
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'interrupted') return 'Interrupted by a hive5-core restart';
  return null;
}

async function runTurn(st: FakeState, s: SessionState, ctx: FakeTurnContext): Promise<void> {
  const a = s.agent!;
  const info = s.session.agent!;
  const { turn, signal } = ctx;
  let outcome: FakeTurnOutcome | void = undefined;
  let failure: string | null = null;
  try {
    outcome = await st.opts.agentScript(ctx);
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  for (const pa of a.approvals.values()) resolveApproval(st, s, pa, 'deny', 'Turn interrupted', null, 'cancelled');
  const status = turnStatus(signal, failure, outcome);
  const result = status === 'succeeded' ? (outcome?.result ?? null) : null;
  const error = turnError(status, failure, outcome);
  const usage = outcome?.usage ?? null;
  info.turnInProgress = false;
  info.lastResult = result;
  info.lastError = error;
  if (usage) info.usage = usage;
  a.abort = null;
  a.running = null;
  st.event(s, 'agent.turn.finished', { turn, status, result, error, usage, claudeSessionId: info.claudeSessionId });
  if (s.session.lifecycle === 'exited') return;
  const next = status === 'interrupted' ? undefined : a.queue.shift();
  info.queued = a.queue.length;
  if (next) {
    startTurn(st, s, next.text, next.mode);
    return;
  }
  if (status === 'succeeded') st.setStatus(s, 'done', null);
  else if (status === 'cancelled') st.setStatus(s, 'idle', 'interrupted');
  else st.setStatus(s, 'error', error);
}

export function startTurn(st: FakeState, s: SessionState, input: string, mode: TurnMode): void {
  const a = s.agent!;
  const info = s.session.agent!;
  info.turns += 1;
  info.turnInProgress = true;
  const turn = info.turns;
  a.abort = new AbortController();
  a.steers = [];
  const signal = a.abort.signal;
  if (s.session.lifecycle !== 'running') st.setLifecycle(s, 'running');
  st.event(s, 'agent.turn.started', { turn, input, mode });
  st.setStatus(s, 'working', null);
  if (!info.claudeSessionId) {
    info.claudeSessionId = randomUUID();
    st.event(s, 'agent.claude_session', { claudeSessionId: info.claudeSessionId });
  }
  a.running = runTurn(st, s, turnContext(st, s, turn, input, mode, signal));
}

function requestApproval(st: FakeState, s: SessionState, req: { tool: string; input?: unknown; title?: string; detail?: string }, signal: AbortSignal): Promise<ApprovalAnswer> {
  if (signal.aborted) return Promise.resolve({ decision: 'deny', message: 'Turn interrupted' });
  const approval: CoreApproval = {
    requestId: `ap_${randomUUID().slice(0, 12)}`,
    sessionId: s.session.id,
    tool: req.tool,
    input: req.input ?? {},
    toolUseId: null,
    title: req.title ?? `${req.tool}`,
    detail: req.detail ?? null,
    createdAt: now(),
  };
  return new Promise((resolve) => {
    s.agent!.approvals.set(approval.requestId, { approval, resolve });
    s.session.pendingApprovals = [...s.agent!.approvals.values()].map((x) => x.approval);
    st.event(s, 'approval.requested', { approval: clone(approval) });
    st.setStatus(s, 'blocked', approval.title);
  });
}

export function resolveApproval(st: FakeState, s: SessionState, pa: PendingApproval, decision: 'allow' | 'deny', message: string | null, decidedBy: string | null, as?: 'cancelled'): void {
  const a = s.agent!;
  if (!a.approvals.delete(pa.approval.requestId)) return;
  s.session.pendingApprovals = [...a.approvals.values()].map((x) => x.approval);
  st.event(s, 'approval.resolved', { requestId: pa.approval.requestId, decision: as ?? decision, message, decidedBy });
  if (a.approvals.size === 0 && s.session.status === 'blocked' && s.session.agent!.turnInProgress) st.setStatus(s, 'working', null);
  pa.resolve({ decision, message });
}

export async function restartCore(st: FakeState): Promise<void> {
  st.emitServer('server.stopping', { reason: 'restart' });
  st.dropConnections();
  const recovering: SessionState[] = [];
  for (const s of st.sessions.values()) {
    if (s.agent?.running) {
      s.agent.abort?.abort(new Error('daemon restart'));
      await s.agent.running.catch(() => {});
      if (s.agent.recoveryPrompt) recovering.push(s);
    }
    if (s.terminal && !s.terminal.exited) exitTerminal(st, s, null, 'daemon_restart');
    if (s.agent && s.session.lifecycle === 'running') st.setLifecycle(s, 'suspended');
  }
  st.daemonId = randomUUID();
  st.startedAt = now();
  for (const s of recovering) startTurn(st, s, s.agent!.recoveryPrompt!, 'recovery');
}
