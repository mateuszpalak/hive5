#!/usr/bin/env node
// Scripted stand-in for `codex app-server` (JSON-RPC over stdio, no "jsonrpc" member, as in the
// real one). Scenario from FAKE_CODEX_SCENARIO; every message received is appended to
// FAKE_CODEX_LOG (one JSON per line) together with the CODEX_HOME it ran with.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// the provider gives Codex a clean environment: tests configure the fake through CODEX_HOME
const cfg = process.env.CODEX_HOME && join(process.env.CODEX_HOME, 'fake-env.json');
if (cfg && existsSync(cfg)) Object.assign(process.env, JSON.parse(readFileSync(cfg, 'utf8')));

const scenario = process.env.FAKE_CODEX_SCENARIO || 'text';
/** the command of the `approval` scenario */
const approvalCommand = process.env.FAKE_CODEX_COMMAND || 'rm -rf build';
const logFile = process.env.FAKE_CODEX_LOG;
const account = process.env.FAKE_CODEX_ACCOUNT || 'chatgpt';
const log = (m) => logFile && appendFileSync(logFile, JSON.stringify({ ...m, codexHome: process.env.CODEX_HOME, secret: process.env.SESSION_SECRET ?? null, args: process.argv.slice(2) }) + '\n');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const notify = (method, params) => send({ method, params });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let nextServerId = 1000;
const waiting = new Map();
/** a server → client request; resolves with the client's result */
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextServerId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const thread = 'thr_fake_1';
let turnN = 0;
let interruptTurn = null;

async function runTurn(turnId, text) {
  notify('turn/started', { threadId: thread, turn: { id: turnId, status: 'inProgress', items: [], error: null } });
  const usage = (input, cached, output) =>
    notify('thread/tokenUsage/updated', {
      threadId: thread,
      turnId,
      tokenUsage: {
        total: {},
        last: { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 },
        modelContextWindow: null,
      },
    });
  const done = (status, error = null) => notify('turn/completed', { threadId: thread, turn: { id: turnId, status, items: [], error } });
  const message = (id, t) => {
    notify('item/started', { threadId: thread, turnId, item: { type: 'agentMessage', id, text: '' } });
    for (const part of t.match(/.{1,6}/g) ?? []) notify('item/agentMessage/delta', { threadId: thread, turnId, itemId: id, delta: part });
    notify('item/completed', { threadId: thread, turnId, item: { type: 'agentMessage', id, text: t } });
  };

  if (scenario === 'text') {
    notify('item/completed', { threadId: thread, turnId, item: { type: 'reasoning', id: 'r1', summary: ['Thinking about the answer'], content: [] } });
    message('m1', `Codex says: ${text}`);
    usage(1200, 200, 50);
    usage(300, 100, 25);
    notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1795975301 }, secondary: null } });
    return done('completed');
  }
  if (scenario === 'approval' || scenario === 'filechange') {
    const item =
      scenario === 'approval'
        ? { type: 'commandExecution', id: 'c1', command: approvalCommand, cwd: '/w', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null }
        : { type: 'fileChange', id: 'f1', changes: [{ path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: '@@' }], status: 'inProgress' };
    notify('item/started', { threadId: thread, turnId, item });
    const method = scenario === 'approval' ? 'item/commandExecution/requestApproval' : 'item/fileChange/requestApproval';
    const answer = await ask(method, { threadId: thread, turnId, itemId: item.id, startedAtMs: Date.now(), ...(scenario === 'approval' ? { command: approvalCommand, cwd: '/w' } : {}) });
    const ok = answer?.decision === 'accept';
    notify('item/completed', {
      threadId: thread,
      turnId,
      item:
        scenario === 'approval'
          ? { ...item, status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? 'removed' : null, exitCode: ok ? 0 : null }
          : { ...item, status: ok ? 'completed' : 'declined' },
    });
    message('m1', ok ? 'Done.' : 'I did not get permission.');
    usage(100, 0, 10);
    return done('completed');
  }
  if (scenario === 'tool') {
    const item = { type: 'dynamicToolCall', id: 'd1', namespace: 'hive', tool: 'post_note', arguments: { text: 'hi' }, status: 'inProgress', contentItems: null, success: null };
    notify('item/started', { threadId: thread, turnId, item });
    const res = await ask('item/tool/call', { threadId: thread, turnId, callId: 'd1', namespace: 'hive', tool: 'post_note', arguments: { text: 'hi' } });
    notify('item/completed', { threadId: thread, turnId, item: { ...item, status: 'completed', contentItems: res.contentItems, success: res.success } });
    message('m1', `Tool: ${res.contentItems?.[0]?.text}`);
    return done('completed');
  }
  if (scenario === 'fail') {
    notify('error', { threadId: thread, turnId, willRetry: false, error: { message: 'You have hit your usage limit', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null } });
    return done('failed', { message: 'You have hit your usage limit', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null });
  }
  if (scenario === 'crash') {
    message('m1', 'Starting…');
    process.stderr.write('panic: something broke\n');
    await sleep(20);
    process.exit(3);
  }
  if (scenario === 'interrupt') {
    message('m1', 'Working for a long time…');
    interruptTurn = () => done('interrupted');
    return;
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    log(m);
    void handle(m);
  }
});
process.stdin.on('end', () => process.exit(0));

async function handle(m) {
  if (m.id !== undefined && !m.method) {
    waiting.get(m.id)?.(m.result ?? null);
    waiting.delete(m.id);
    return;
  }
  const reply = (result) => send({ id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return reply({ userAgent: 'hive5/0.171.0 (fake)', codexHome: process.env.CODEX_HOME ?? '', platformFamily: 'unix', platformOs: 'linux' });
    case 'initialized':
      return;
    case 'account/read':
      return reply(
        account === 'none' ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: 'ala@example.com', planType: 'plus', workspaceName: null }, requiresOpenaiAuth: true },
      );
    case 'account/rateLimits/read':
      if (process.env.FAKE_CODEX_LIMITS === 'error') return send({ id: m.id, error: { code: -32603, message: 'backend unavailable' } });
      return reply({
        rateLimits: { limitId: 'codex', primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1795975301 }, secondary: { usedPercent: 49, windowDurationMins: 10080, resetsAt: 1796238771 } },
      });
    case 'account/login/start':
      reply({ type: 'chatgptDeviceCode', loginId: 'login_1', verificationUrl: 'https://auth.example/codex/device', userCode: 'ABCD-1234' });
      if (process.env.FAKE_CODEX_LOGIN !== 'never')
        setTimeout(
          () => notify('account/login/completed', { loginId: 'login_1', success: process.env.FAKE_CODEX_LOGIN !== 'fail', error: process.env.FAKE_CODEX_LOGIN === 'fail' ? 'denied' : null }),
          Number(process.env.FAKE_CODEX_LOGIN_DELAY ?? 20),
        );
      return;
    case 'account/login/cancel':
    case 'account/logout':
      return reply({});
    case 'thread/start':
    case 'thread/resume':
      return reply({ thread: { id: m.params?.threadId ?? thread }, model: 'gpt-fake', approvalPolicy: m.params?.approvalPolicy, sandbox: {} });
    case 'turn/start': {
      const turnId = `turn_${++turnN}`;
      reply({ turn: { id: turnId, status: 'inProgress', items: [], error: null } });
      const text = m.params?.input?.[0]?.text ?? '';
      setTimeout(() => void runTurn(turnId, text), 5);
      return;
    }
    case 'turn/interrupt':
      reply({});
      interruptTurn?.();
      return;
    default:
      return send({ id: m.id, error: { code: -32601, message: `unknown ${m.method}` } });
  }
}
