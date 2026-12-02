import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { WebModule } from '../module-api';
// Static on purpose (PLQ-535): loading every real web module transforms most of the app. As a
// dynamic import inside the test body that cost counted against the 5 s test timeout and timed out
// under CPU load; as a top-level import it is part of the file's import phase, which has no
// per-test timeout. `registerModuleSlots` replaces the registry, so the import's own registration
// does not leak into the other tests.
import { webModules } from '../app/modules';
import { ModuleSlot, moduleMenuItems, registerModuleSlots, slotEntries } from './slots';

const props = { channelId: 'c1', channelName: 'incydent', canWrite: true, archived: false };

describe('module slots', () => {
  it('renders the entries of every module in order with the host props', () => {
    const modules: WebModule[] = [
      { id: 'b', slots: { 'channel.header': [{ id: 'pins', order: 10, component: ({ channelName }) => <span>pins:{channelName}</span> }] } },
      { id: 'a', slots: { 'channel.header': [{ id: 'canvas', order: 20, component: ({ canWrite }) => <span>canvas:{String(canWrite)}</span> }] } },
      { id: 'c' },
    ];
    registerModuleSlots(modules);
    expect(slotEntries('channel.header').map((e) => `${e.moduleId}:${e.id}`)).toEqual(['b:pins', 'a:canvas']);
    const { container } = render(<ModuleSlot name="channel.header" props={props} />);
    expect(container.textContent).toBe('pins:incydentcanvas:true');
    expect(screen.queryByText('pins:incydent')).toBeTruthy();
  });

  it('renders nothing for an empty slot and collects menu items', () => {
    registerModuleSlots([
      {
        id: 'm',
        menuItems: {
          'channel.create': [
            { id: 'z', label: 'Z', order: 20, to: '/z' },
            { id: 'tpl', label: 'Nowy kanał z szablonu', order: 10, to: '/channels/new' },
          ],
        },
      },
    ]);
    const { container } = render(<ModuleSlot name="task.panel" props={{ taskId: 't', projectId: 'p' }} />);
    expect(container.innerHTML).toBe('');
    expect(moduleMenuItems('channel.create').map((i) => i.to)).toEqual(['/channels/new', '/z']);
  });

  it('the real modules fill the channel, task and menu extension points', () => {
    registerModuleSlots(webModules);
    expect(slotEntries('channel.header').map((e) => e.id)).toEqual(expect.arrayContaining(['marketplace.pins', 'canvas.button']));
    expect(slotEntries('channel.panel').map((e) => e.id)).toContain('canvas.dock');
    expect(slotEntries('task.panel').map((e) => e.id)).toContain('workflows.gate-rules');
    expect(moduleMenuItems('channel.create').map((i) => i.label)).toContain('Nowy kanał z szablonu');
    expect(webModules.find((m) => m.id === 'chat')?.settingsCards?.map((c) => `${c.slot}:${c.id}`)).toContain('notifications:chat.notifications');
  });
});
