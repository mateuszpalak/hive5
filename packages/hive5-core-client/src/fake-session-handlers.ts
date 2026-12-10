import { randomUUID } from 'node:crypto';
import type { CoreSessionStatus } from '@hive/contracts';
import { CORE_ERROR, type CoreEventMap, type SessionStartParams } from './protocol.ts';
import { clone, matchLabels, now, RpcFailure, type FakeState } from './fake-state.ts';
import { resolveApproval, sendToSession, startSession } from './fake-agent.ts';
import { exitTerminal, releaseControl, screen, takeOver, termWrite } from './fake-terminal.ts';
import type { Connection, FakeMethodTable, FakeParams, FakeReply } from './fake-types.ts';

function listSessions(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.list'> {
  const kind = p['kind'] as string | undefined;
  const labels = (p['labels'] ?? {}) as Record<string, string>;
  const statuses = p['status'] as CoreSessionStatus[] | undefined;
  const includeExited = p['includeExited'] === true;
  const sessions = [...st.sessions.values()]
    .map((s) => s.session)
    .filter((s) => (!kind || s.kind === kind) && matchLabels(s.labels, labels) && (!statuses || statuses.includes(s.status)) && (includeExited || s.lifecycle !== 'exited'));
  return { result: { sessions: sessions.map(clone) } };
}

function interruptSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.interrupt'> {
  const s = st.get(p);
  if (s.agent) s.agent.abort?.abort(new Error(String(p['reason'] ?? 'interrupted')));
  else if (s.terminal && !s.terminal.exited) termWrite(st, s, '^C\r\n$ ');
  return { result: { session: clone(s.session) } };
}

function killSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.kill'> {
  const s = st.get(p);
  if (s.agent) {
    s.agent.queue = [];
    s.agent.abort?.abort(new Error('killed'));
    for (const pa of s.agent.approvals.values()) pa.resolve({ decision: 'deny', message: 'Session ended' });
  }
  if (s.terminal && !s.terminal.exited) exitTerminal(st, s, null, 'killed');
  if (s.session.lifecycle !== 'exited') {
    s.session.endedAt = now();
    st.setLifecycle(s, 'exited');
    st.event(s, 'session.exited', { exitCode: null, signal: (p['signal'] as string | undefined) ?? 'TERM', reason: 'killed' });
  }
  if (p['remove'] === true) {
    st.sessions.delete(s.session.id);
    st.event(s, 'session.removed', {});
    return { result: { session: null } };
  }
  return { result: { session: clone(s.session) } };
}

function readSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.read'> {
  const s = st.get(p);
  const format = (p['format'] as string | undefined) ?? 'events';
  if (format === 'screen') {
    if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'Only terminal sessions have a screen');
    return { result: { format: 'screen', screen: screen(s, Number(p['scrollbackLines'] ?? 0)) } };
  }
  const events = st.journal.filter((e) => e.sessionId === s.session.id);
  if (format === 'transcript') {
    const parts: string[] = [];
    for (const e of events) {
      if (e.type === 'agent.turn.started') parts.push(`## User\n\n${(e.data as CoreEventMap['agent.turn.started']).input}`);
      if (e.type === 'agent.event') {
        const ev = (e.data as CoreEventMap['agent.event']).event;
        if (ev.type === 'message') parts.push(`## Claude\n\n${ev.text}`);
        if (ev.type === 'tool_use') parts.push(`> tool ${ev.name}: ${JSON.stringify(ev.input)}`);
      }
    }
    return { result: { format: 'transcript', text: parts.join('\n\n') } };
  }
  const fromSeq = Number(p['fromSeq'] ?? 0);
  const limit = Math.min(Number(p['limit'] ?? 500), 5000);
  const after = events.filter((e) => e.seq > fromSeq);
  const page = after.slice(0, limit);
  return { result: { format: 'events', events: page, nextSeq: page.at(-1)?.seq ?? fromSeq, more: after.length > page.length } };
}

function attachSession(st: FakeState, conn: Connection, p: FakeParams): FakeReply<'session.attach'> {
  const s = st.get(p);
  const mode = (p['mode'] as 'observe' | 'control' | undefined) ?? 'observe';
  if (mode === 'control' && s.terminal) {
    const current = s.session.terminal!.controller;
    if (current && current !== conn.id && p['force'] !== true) throw new RpcFailure(CORE_ERROR.invalidState, 'not_controller', 'Another client controls the terminal (use force)');
    if (current && current !== conn.id) takeOver(st, s, current);
    s.session.terminal!.controller = conn.id;
    st.event(s, 'terminal.control', { controller: conn.id });
  }
  const attachmentId = `a_${randomUUID().slice(0, 8)}`;
  conn.attachments.set(attachmentId, { sessionId: s.session.id, mode });
  return { result: { attachmentId, session: clone(s.session), screen: s.terminal ? screen(s) : null } };
}

function detachSession(st: FakeState, conn: Connection, p: FakeParams): FakeReply<'session.detach'> {
  const attachmentId = String(p['attachmentId'] ?? '');
  if (!conn.attachments.has(attachmentId)) throw new RpcFailure(CORE_ERROR.notFound, 'attachment_not_found', 'No such attachment');
  releaseControl(st, conn.attachments.get(attachmentId)!.sessionId, conn, attachmentId);
  conn.attachments.delete(attachmentId);
  return { result: { ok: true } };
}

function approveSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.approve'> {
  const s = st.get(p);
  const requestId = String(p['requestId'] ?? '');
  const pa = s.agent?.approvals.get(requestId);
  if (!pa) {
    const decided = st.journal.some((e) => e.type === 'approval.resolved' && e.sessionId === s.session.id && (e.data as CoreEventMap['approval.resolved']).requestId === requestId);
    throw decided
      ? new RpcFailure(CORE_ERROR.invalidState, 'already_decided', 'This request has already been decided')
      : new RpcFailure(CORE_ERROR.notFound, 'approval_not_found', 'No such approval request');
  }
  const decision = p['decision'] === 'allow' ? 'allow' : 'deny';
  const message = typeof p['message'] === 'string' ? p['message'] : null;
  resolveApproval(st, s, pa, decision, message, typeof p['decidedBy'] === 'string' ? p['decidedBy'] : null);
  return { result: { session: clone(s.session) } };
}

function ackSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.ack'> {
  const s = st.get(p);
  if (s.session.status === 'done' || s.session.status === 'error') st.setStatus(s, 'idle', null);
  return { result: { session: clone(s.session) } };
}

function updateSession(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'session.update'> {
  const s = st.get(p);
  if (p['name'] !== undefined) s.session.name = (p['name'] as string | null) ?? null;
  for (const [k, v] of Object.entries((p['labels'] ?? {}) as Record<string, string | null>)) {
    if (v === null) delete s.session.labels[k];
    else s.session.labels[k] = v;
  }
  s.session.updatedAt = now();
  st.event(s, 'session.updated', { session: clone(s.session) });
  return { result: { session: clone(s.session) } };
}

export const sessionHandlers = {
  'session.start': (st, _conn, p) => startSession(st, p as FakeParams & SessionStartParams),
  'session.list': listSessions,
  'session.get': (st, _conn, p) => ({ result: { session: clone(st.get(p).session) } }),
  'session.send': (st, _conn, p) => sendToSession(st, p),
  'session.interrupt': interruptSession,
  'session.kill': killSession,
  'session.read': readSession,
  'session.attach': attachSession,
  'session.detach': detachSession,
  'session.approve': approveSession,
  'session.ack': ackSession,
  'session.update': updateSession,
} satisfies Partial<FakeMethodTable>;
