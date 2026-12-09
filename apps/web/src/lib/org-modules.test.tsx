import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import type { WebModule } from '../module-api';
import { enabledOnly, isModuleOn, orgModules, useModuleEnabled, useModulesOff } from './org-modules';
import { setApiOrg } from './api';
import { moduleMenuItems, ModuleSlot, registerModuleSlots, slotEntries } from './slots';
import { WsClient } from './ws';

afterEach(() => {
  cleanup();
  orgModules.reset();
  registerModuleSlots([]);
});

type Socket = { onmessage: ((ev: { data: string }) => void) | null };

function fakeWs(): { client: WsClient; send(frame: unknown): void } {
  const sockets: Socket[] = [];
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
  const client = new WsClient(() => 'ws://test/ws', FakeSocket as unknown as typeof WebSocket);
  client.start();
  return { client, send: (frame) => sockets[0]!.onmessage?.({ data: JSON.stringify(frame) }) };
}

describe('switched-off modules on the client (PLQ-639, D86)', () => {
  it('knows nothing by default: every module is on (older servers, before the hello)', () => {
    setApiOrg('o1');
    expect(isModuleOn('workflows')).toBe(true);
    const { result } = renderHook(() => useModulesOff());
    expect(result.current.size).toBe(0);
  });

  it('takes the state of every org from the WS hello and live changes from modules.changed', () => {
    setApiOrg('o1');
    const ws = fakeWs();
    const { result } = renderHook(() => useModuleEnabled('workflows'));
    expect(result.current).toBe(true);

    act(() =>
      ws.send({
        t: 'hello',
        userId: 'me',
        connectionId: 'c',
        online: [],
        modulesOff: [
          { orgId: 'o1', ids: ['workflows'] },
          { orgId: 'o2', ids: ['canvas'] },
        ],
      }),
    );
    expect(result.current).toBe(false);
    expect(isModuleOn('canvas')).toBe(true); // off only in o2
    expect(orgModules.offIn('o2').has('canvas')).toBe(true);

    act(() =>
      ws.send({
        t: 'event',
        type: 'modules.changed',
        ts: new Date().toISOString(),
        payload: {
          orgId: 'o1',
          moduleId: 'workflows',
          enabled: true,
          modules: [
            { id: 'workflows', optional: true, requires: [], enabled: true },
            { id: 'chat', optional: false, requires: [], enabled: true },
          ],
        },
      }),
    );
    expect(result.current).toBe(true);
    ws.client.stop();
  });

  it('a hello without modulesOff (older server) leaves the state alone', () => {
    setApiOrg('o1');
    orgModules.setOff('o1', ['team']);
    const ws = fakeWs();
    ws.send({ t: 'hello', userId: 'me', connectionId: 'c', online: [] });
    expect(isModuleOn('team')).toBe(false);
    ws.client.stop();
  });

  it('remembers the last known state per org, so a reload does not flash a switched-off module', () => {
    orgModules.setOff('o1', ['canvas']);
    expect(localStorage.getItem('hive.modulesOff.o1')).toBe('["canvas"]');
    localStorage.setItem('hive.modulesOff.o9', JSON.stringify(['team']));
    expect(orgModules.offIn('o9').has('team')).toBe(true);
    orgModules.setOff('o9', []); // the hello wins
    expect(orgModules.offIn('o9').size).toBe(0);
    expect(localStorage.getItem('hive.modulesOff.o9')).toBeNull();
  });

  it('enabledOnly keeps core items and items of modules that are on', () => {
    const items = [{ m: 'chat' }, { m: 'workflows' }, { m: undefined }];
    expect(enabledOnly(items, new Set(['workflows']), (i) => i.m)).toEqual([{ m: 'chat' }, { m: undefined }]);
  });

  it('leaves out slot entries and menu items of a module that is off', () => {
    const Canvas = () => <span>canvas</span>;
    const Pins = () => <span>pins</span>;
    const modules: WebModule[] = [
      { id: 'canvas', slots: { 'channel.header': [{ id: 'doc', order: 1, component: Canvas }] }, menuItems: { 'channel.create': [{ id: 'tpl', label: 'From a template', order: 1, to: '/x' }] } },
      { id: 'chat', slots: { 'channel.header': [{ id: 'pins', order: 2, component: Pins }] } },
    ];
    registerModuleSlots(modules);
    setApiOrg('o1');
    const props = { channel: { id: 'c1' } } as never;
    const { container } = render(<ModuleSlot name="channel.header" props={props} />);
    expect(container.textContent).toBe('canvaspins');

    act(() => orgModules.setOff('o1', ['canvas']));
    expect(container.textContent).toBe('pins');
    expect(slotEntries('channel.header').map((e) => e.id)).toEqual(['pins']);
    expect(moduleMenuItems('channel.create')).toEqual([]);

    act(() => orgModules.setOff('o1', []));
    expect(container.textContent).toBe('canvaspins');
    expect(moduleMenuItems('channel.create').map((i) => i.id)).toEqual(['tpl']);
  });
});
