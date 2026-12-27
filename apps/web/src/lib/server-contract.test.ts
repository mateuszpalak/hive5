import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_CONTRACT_REVISION, SERVER_CAPABILITIES, serverHas } from '@hive/contracts';
import { CAPABILITY_LABEL, compatibilityTitle, contractState, serverContract } from './server-contract';
import { WsClient } from './ws';

afterEach(() => serverContract.reset());

describe('server contract store (PLQ-421)', () => {
  it('is unknown until the server says, and unknown stays unknown for servers that do not report capabilities', () => {
    expect(serverContract.get()).toBeNull();
    expect(serverHas(serverContract.get(), 'dm-tabs')).toBeNull();
    serverContract.announce({});
    expect(serverContract.get()).toEqual({ revision: 0, capabilities: null });
    expect(serverHas(serverContract.get(), 'dm-tabs')).toBeNull();
  });

  it('notifies only when the contract changes', () => {
    const l = vi.fn();
    const off = serverContract.subscribe(l);
    serverContract.announce({ contractRevision: 1, capabilities: ['dm-tabs', 'herdr'] });
    serverContract.announce({ contractRevision: 1, capabilities: ['herdr', 'dm-tabs'] });
    expect(l).toHaveBeenCalledTimes(1);
    serverContract.announce({ contractRevision: 1, capabilities: ['herdr'] });
    expect(l).toHaveBeenCalledTimes(2);
    expect(serverHas(serverContract.get(), 'dm-tabs')).toBe(false);
    expect(serverHas(serverContract.get(), 'herdr')).toBe(true);
    off();
  });

  it('takes the contract from every WS hello (a reconnect may land on an updated server)', () => {
    const sockets: { onopen: (() => void) | null; onmessage: ((ev: { data: string }) => void) | null; readyState: number; send(): void; close(): void }[] = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor() {
        sockets.push(this);
      }
      send() {}
      close() {}
    }
    const c = new WsClient(() => 'ws://test/ws', FakeSocket as unknown as typeof WebSocket);
    c.start();
    sockets[0]!.onmessage?.({ data: JSON.stringify({ t: 'hello', userId: 'me', connectionId: 'c', online: [] }) });
    expect(serverContract.get()?.revision).toBe(0);
    sockets[0]!.onmessage?.({ data: JSON.stringify({ t: 'hello', userId: 'me', connectionId: 'c2', online: [], contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] }) });
    expect(serverContract.get()?.revision).toBe(API_CONTRACT_REVISION);
    expect(serverHas(serverContract.get(), 'limit-pause')).toBe(true);
    c.stop();
  });

  it('names the side that needs an update and what is missing', () => {
    serverContract.announce({ contractRevision: 0, capabilities: ['dm-tabs'] });
    const older = contractState(serverContract.get(), 1)!;
    expect(compatibilityTitle(older.compatibility)).toBe('Serwer wymaga aktualizacji (wersja 0, potrzebna 1)');
    expect(older.missing).toContain('herdr');
    expect(older.missing).not.toContain('dm-tabs');
    serverContract.announce({ contractRevision: 2, capabilities: [...SERVER_CAPABILITIES] });
    const newer = contractState(serverContract.get(), 1)!;
    expect(compatibilityTitle(newer.compatibility)).toBe('Zaktualizuj aplikację (serwer: wersja 2, aplikacja: 1)');
    expect(newer.missing).toEqual([]);
    expect(compatibilityTitle(contractState(serverContract.get(), 2)!.compatibility)).toBeNull();
  });

  it('has a label for every capability', () => {
    for (const c of SERVER_CAPABILITIES) expect(CAPABILITY_LABEL[c].length).toBeGreaterThan(3);
  });
});
