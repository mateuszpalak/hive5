import { describe, expect, it, vi } from 'vitest';
import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: {}, useSession: vi.fn(), useWsEvent: vi.fn() }));

import {
  blockedNotices,
  EarlyOutput,
  endText,
  fitFontSize,
  herdrLiveLink,
  InputQueue,
  keySequence,
  liveSizing,
  MAX_INPUT_CHARS,
  readResizeOnPhone,
  statusTone,
  writeResizeOnPhone,
} from './herdr-live';
import { attachCommand } from './HerdrLivePage';

const pane = (extra: Partial<LocalSession> = {}): LocalSession => ({
  id: 'herdr:hc:t5t',
  source: 'herdr',
  workspace: 'hc',
  herdrSession: 'hc',
  paneId: 't5t',
  workspaceId: 'sp1',
  tabId: 'tb1',
  agent: 'claude-code',
  title: 'Czy mogę usunąć plik?',
  status: 'blocked',
  cwd: '/repo',
  focused: false,
  ...extra,
});

const device = (sessions: LocalSession[]): DeviceLocalSessions => ({ deviceId: 'd1', deviceName: 'MacBook Ali', online: true, available: true, error: null, sessions, updatedAt: null, live: true });

describe('herdr live view helpers (PLQ-470)', () => {
  it('links to the live view with the session id encoded', () => {
    expect(herdrLiveLink('d1', 'herdr:default:w1:p1')).toBe('/herdr/d1/herdr%3Adefault%3Aw1%3Ap1');
  });

  it('keeps the attach command for answering outside Hive5', () => {
    expect(attachCommand(pane({ workspace: 'default', paneId: 'w1:p1' }))).toBe('herdr agent attach w1:p1');
    expect(attachCommand(pane({ workspace: 'praca', paneId: 'w2:p3' }))).toBe('herdr --session praca agent attach w2:p3');
    expect(attachCommand(pane({ workspace: 'hc', paneId: 'laptop/t10' }))).toBe('hc attach laptop/t10');
    expect(attachCommand(pane({ workspace: 'hc-work', paneId: 't3' }))).toBe('HC_SESSION=work hc attach t3');
  });

  it('reads the herdr session from `herdrSession` when a server older than PLQ-543 sends no `workspace`', () => {
    const old = { ...pane({ herdrSession: 'hc-work', paneId: 't3' }), workspace: undefined } as unknown as LocalSession;
    expect(attachCommand(old)).toBe('HC_SESSION=work hc attach t3');
  });

  it('amber only for an agent waiting for a person', () => {
    expect(statusTone('blocked')).toBe('waiting');
    expect(statusTone('working')).toBe('info');
    expect(statusTone('done')).toBe('success');
    expect(statusTone('idle')).toBe('neutral');
    expect(statusTone('unknown')).toBe('neutral');
  });

  it('a sticky Notice Island entry „herdr: <agent> czeka” per waiting agent, opening its view', () => {
    const now = new Date('2026-11-29T12:00:00.000Z');
    const notices = blockedNotices([device([pane(), pane({ id: 'herdr:hc:t6', paneId: 't6', status: 'working' }), pane({ id: 'herdr:hc:t7', agent: null, title: null })])], now);
    expect(notices).toEqual([
      {
        key: 'herdr:d1:herdr:hc:t5t',
        kind: 'herdr',
        sticky: true,
        title: 'herdr: claude-code czeka',
        body: 'Czy mogę usunąć plik? · MacBook Ali',
        link: '/herdr/d1/herdr%3Ahc%3At5t',
        createdAt: now.toISOString(),
      },
      { key: 'herdr:d1:herdr:hc:t7', kind: 'herdr', sticky: true, title: 'herdr: agent czeka', body: 'MacBook Ali', link: '/herdr/d1/herdr%3Ahc%3At7', createdAt: now.toISOString() },
    ]);
  });

  it('quick keys follow the cursor-key mode', () => {
    expect(keySequence('enter', false)).toBe('\r');
    expect(keySequence('ctrl-c', false)).toBe('\x03');
    expect(keySequence('esc', false)).toBe('\x1b');
    expect(keySequence('up', false)).toBe('\x1b[A');
    expect(keySequence('up', true)).toBe('\x1bOA');
    expect(keySequence('down', true)).toBe('\x1bOB');
  });

  it('sends typing in order, batching what arrives during a request, and splits long pastes', async () => {
    const sent: string[] = [];
    let release: () => void = () => {};
    const q = new InputQueue(
      (d) => {
        sent.push(d);
        return new Promise<void>((r) => (release = r));
      },
      () => {},
    );
    q.push('t');
    q.push('a');
    q.push('k\r');
    expect(sent).toEqual(['t']);
    release();
    await vi.waitFor(() => expect(sent).toEqual(['t', 'ak\r']));
    release();
    const long = 'x'.repeat(MAX_INPUT_CHARS + 10);
    q.push(long);
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toHaveLength(MAX_INPUT_CHARS);
    release();
    await vi.waitFor(() => expect(sent[3]).toHaveLength(10));
  });

  it('a failed send drops what was queued and reports once', async () => {
    const errors: string[] = [];
    const q = new InputQueue(
      () => Promise.reject(new Error('Za szybko')),
      (e) => errors.push(e.message),
    );
    q.push('abc');
    await vi.waitFor(() => expect(errors).toEqual(['Za szybko']));
  });

  it('keeps output that came before the attach answered, briefly and bounded', () => {
    const e = new EarlyOutput(10, 1000);
    e.keep('lv_1', 'aGk=', 0);
    e.keep('lv_1', 'eA==', 10);
    e.keep('lv_1', 'too-long-chunk', 20);
    expect(e.take('lv_1')).toEqual(['aGk=', 'eA==']);
    expect(e.take('lv_1')).toEqual([]);
    e.keep('lv_2', 'aGk=', 0);
    e.keep('lv_3', 'aGk=', 5000);
    expect(e.take('lv_2')).toEqual([]);
  });

  it('explains why a view ended', () => {
    expect(endText('exited')).toBe('Sesja w herdr się zakończyła.');
    expect(endText('removed')).toContain('wyłączone');
    expect(endText('offline')).toBe('Urządzenie rozłączyło się.');
    expect(endText('weird')).toContain('weird');
  });

  it('desktop control resizes the pane; a phone keeps its size and fits the width unless the toggle is on (D38)', () => {
    expect(liveSizing(false, false)).toEqual({ keepSize: false, fitWidth: false });
    expect(liveSizing(false, true)).toEqual({ keepSize: false, fitWidth: false });
    expect(liveSizing(true, false)).toEqual({ keepSize: true, fitWidth: true });
    expect(liveSizing(true, true)).toEqual({ keepSize: false, fitWidth: false });
  });

  it('scales the font so the whole width fits', () => {
    // 200 columns on a 370 px phone: 370 / (200 × 0.6) ≈ 3.08 → the floor of 4 px
    expect(fitFontSize(370, 200)).toBe(4);
    expect(fitFontSize(370, 80)).toBe(7.7);
    expect(fitFontSize(2000, 80)).toBe(13);
    expect(fitFontSize(0, 80)).toBe(13);
  });

  it('remembers „Dopasuj terminal do ekranu” on this device, off by default', () => {
    localStorage.clear();
    expect(readResizeOnPhone()).toBe(false);
    writeResizeOnPhone(true);
    expect(readResizeOnPhone()).toBe(true);
    writeResizeOnPhone(false);
    expect(readResizeOnPhone()).toBe(false);
  });
});
