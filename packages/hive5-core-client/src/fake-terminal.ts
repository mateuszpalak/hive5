import type { CoreScreen } from './protocol.ts';
import { now, type FakeState } from './fake-state.ts';
import type { Connection, SessionState } from './fake-types.ts';

export const KEYS: Record<string, string> = {
  Enter: '\r',
  'C-c': '\u0003',
  'C-d': '\u0004',
  Tab: '\t',
  Esc: '\u001b',
  Up: '\u001b[A',
  Down: '\u001b[B',
  Right: '\u001b[C',
  Left: '\u001b[D',
  Backspace: '\u007f',
};

export function termInput(st: FakeState, s: SessionState, data: string): void {
  const t = s.terminal!;
  for (const ch of data) {
    if (ch === '\r' || ch === '\n') {
      const cmd = t.current.replace(/^\$ /, '');
      termWrite(st, s, '\r\n');
      if (cmd.trim() === 'exit') {
        exitTerminal(st, s, 0, null);
        return;
      }
      if (cmd.trim()) termWrite(st, s, `${cmd}\r\n`);
      termWrite(st, s, '$ ');
    } else if (ch === '\u0003') {
      termWrite(st, s, '^C\r\n$ ');
    } else if (ch === '\u0004') {
      exitTerminal(st, s, 0, null);
      return;
    } else termWrite(st, s, ch);
  }
}

export function termWrite(st: FakeState, s: SessionState, out: string): void {
  const t = s.terminal!;
  for (const ch of out) {
    if (ch === '\n') {
      t.lines.push(t.current);
      t.current = '';
    } else if (ch !== '\r') t.current += ch;
  }
  if (t.lines.length > 5000) t.lines.splice(0, t.lines.length - 5000);
  t.outputSeq += 1;
  const dataBase64 = Buffer.from(out, 'utf8').toString('base64');
  for (const conn of st.connections)
    for (const [attachmentId, a] of conn.attachments)
      if (a.sessionId === s.session.id) st.notify(conn, 'terminal.output', { attachmentId, sessionId: s.session.id, outputSeq: t.outputSeq, dataBase64 });
  if (s.session.status !== 'working') st.setStatus(s, 'working', null);
  clearTimeout(st.idleTimers.get(s.session.id));
  st.idleTimers.set(
    s.session.id,
    setTimeout(() => {
      if (!t.exited && s.session.status === 'working') st.setStatus(s, 'idle', null);
    }, 50).unref(),
  );
}

export function screen(s: SessionState, scrollback = 0): CoreScreen {
  const t = s.terminal!;
  const info = s.session.terminal!;
  const all = [...t.lines, t.current];
  const visible = all.slice(-(info.rows + Math.max(0, scrollback)));
  return {
    cols: info.cols,
    rows: info.rows,
    lines: visible.map((l) => l.trimEnd()),
    cursor: { row: Math.min(visible.length, info.rows) - 1, col: t.current.length, visible: !t.exited },
    title: info.title,
    outputSeq: t.outputSeq,
  };
}

export function exitTerminal(st: FakeState, s: SessionState, code: number | null, reason: string | null): void {
  const t = s.terminal!;
  if (t.exited) return;
  t.exited = true;
  clearTimeout(st.idleTimers.get(s.session.id));
  s.session.terminal!.exitCode = code;
  s.session.endedAt = now();
  st.setLifecycle(s, 'exited');
  st.event(s, 'session.exited', { exitCode: code, signal: null, reason });
  st.setStatus(s, code === 0 ? 'done' : 'error', reason);
  for (const conn of st.connections)
    for (const [attachmentId, a] of [...conn.attachments]) {
      if (a.sessionId !== s.session.id) continue;
      conn.attachments.delete(attachmentId);
      st.notify(conn, 'session.detached', { attachmentId, sessionId: s.session.id, reason: 'exited' });
    }
}

export function takeOver(st: FakeState, s: SessionState, previous: string): void {
  for (const conn of st.connections) {
    if (conn.id !== previous) continue;
    for (const [attachmentId, a] of [...conn.attachments]) {
      if (a.sessionId !== s.session.id || a.mode !== 'control') continue;
      conn.attachments.delete(attachmentId);
      st.notify(conn, 'session.detached', { attachmentId, sessionId: s.session.id, reason: 'taken_over' });
    }
  }
}

export function releaseControl(st: FakeState, sessionId: string, conn: Connection, attachmentId: string): void {
  const s = st.sessions.get(sessionId);
  const a = conn.attachments.get(attachmentId);
  if (!s?.session.terminal || !a || a.mode !== 'control') return;
  if (s.session.terminal.controller === conn.id) {
    s.session.terminal.controller = null;
    st.event(s, 'terminal.control', { controller: null });
  }
}
