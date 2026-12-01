import { afterEach, describe, expect, it, vi } from 'vitest';
import { WsClient } from './ws';

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

afterEach(() => {
  FakeSocket.instances = [];
  vi.useRealTimers();
});

const make = () => new WsClient(() => 'ws://test/ws', FakeSocket as unknown as typeof WebSocket);

describe('WsClient', () => {
  it('dispatches typed events and tracks presence', () => {
    const c = make();
    c.start();
    const s = FakeSocket.instances[0]!;
    s.open();
    const handler = vi.fn();
    c.on('task.created', handler);
    s.receive({ t: 'hello', userId: 'me', connectionId: 'c', online: [{ userId: 'u2', status: 'away' }] });
    s.receive({ t: 'event', type: 'task.created', payload: { task: { id: 't1' } }, ts: 'now' });
    expect(handler).toHaveBeenCalledWith({ task: { id: 't1' } }, 'now');
    expect(c.presence('u2')).toBe('away');
    expect(c.presence('me')).toBe('online');
    s.receive({ t: 'presence', userId: 'u2', status: 'offline' });
    expect(c.presence('u2')).toBe('offline');
    c.stop();
  });

  it('re-subscribes topics after reconnect with backoff', () => {
    vi.useFakeTimers();
    const c = make();
    const unsub = c.subscribe('workflow.run:1');
    c.start();
    FakeSocket.instances[0]!.open();
    expect(FakeSocket.instances[0]!.sent).toEqual([{ t: 'subscribe', topics: ['workflow.run:1'] }]);
    FakeSocket.instances[0]!.close();
    expect(c.status).toBe('closed');
    vi.advanceTimersByTime(1000);
    const second = FakeSocket.instances[1]!;
    second.open();
    expect(second.sent).toEqual([{ t: 'subscribe', topics: ['workflow.run:1'] }]);
    unsub();
    expect(second.sent.at(-1)).toEqual({ t: 'unsubscribe', topics: ['workflow.run:1'] });
    c.stop();
  });

  it('queues messages until open but drops typing', () => {
    const c = make();
    c.start();
    c.send({ t: 'presence', status: 'away' });
    c.sendTyping('ch1');
    const s = FakeSocket.instances[0]!;
    s.open();
    expect(s.sent).toEqual([{ t: 'presence', status: 'away' }]);
    c.stop();
  });

  it('tracks typing per channel and expires it', () => {
    vi.useFakeTimers();
    const c = make();
    c.start();
    const s = FakeSocket.instances[0]!;
    s.open();
    s.receive({ t: 'typing', userId: 'u2', channelId: 'c1', threadId: null });
    expect(c.typing('c1').map((t) => t.userId)).toEqual(['u2']);
    expect(c.typing('c2')).toEqual([]);
    vi.advanceTimersByTime(5000);
    expect(c.typing('c1')).toEqual([]);
    c.stop();
  });

  it('drops and counts invalid server messages without throwing (PLQ-515)', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const c = make();
    c.start();
    const s = FakeSocket.instances[0]!;
    s.open();
    const handler = vi.fn();
    const frames = vi.fn();
    c.on('task.created', handler);
    c.onFrame(frames);
    expect(() => s.onmessage?.({ data: '{not json' })).not.toThrow();
    expect(() => s.receive({ t: 'presence', userId: 'u2', status: 'busy' })).not.toThrow();
    expect(() => s.receive({ t: 'hello', userId: 'me' })).not.toThrow();
    expect(() => s.receive({ t: 'event', type: 'task.created', payload: null, ts: 'now' })).not.toThrow();
    expect(() => s.receive({ t: 'event', type: 'agent.run.event', payload: { runId: 'r1' }, ts: 'now' })).not.toThrow();
    expect(() => s.receive(42)).not.toThrow();
    expect(c.droppedMessages).toBe(6);
    expect(debug).toHaveBeenCalledTimes(6);
    expect(debug.mock.calls[1]?.[1]).toMatchObject({ kind: 'presence', dropped: 2 });
    expect(handler).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    expect(c.presence('u2')).toBe('offline');
    expect(c.userId).toBeNull();

    s.receive({ t: 'event', type: 'task.created', payload: { task: { id: 't1' } }, ts: 'now' });
    expect(handler).toHaveBeenCalledWith({ task: { id: 't1' } }, 'now');
    expect(c.droppedMessages).toBe(6);
    c.stop();
    debug.mockRestore();
  });
});
