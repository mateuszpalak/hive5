import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EXTERNAL_WORKSPACE_SOURCES, type DeviceLocalSessions, type ExternalWorkspaceSource, type LocalSession } from '@hive/contracts';

const h = vi.hoisted(() => ({
  features: new Set<string>(),
  capabilities: new Set<string>(),
  handlers: new Map<string, (e: { source?: string }) => void>(),
  get: vi.fn(async (_url: string) => ({ devices: [] })),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: h.get },
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'me' } }),
  useFeature: (id: string) => h.features.has(id),
  useServerCapability: (id: string) => (h.capabilities.has(id) ? true : null),
  useWsEvent: (type: string, handler: (e: { source?: string }) => void) => void h.handlers.set(type, handler),
}));

import { blockedNotices, toolSessionLink, toolSessionsKey, useToolSessions } from './tools';

const ALL_TOOLS_KEY = ['runners', 'local-sessions', 'o1'];

interface Expected {
  capability: string | null;
  url: string;
  key: string[];
  refreshedBy: (ExternalWorkspaceSource | undefined)[];
  refreshedByDevice: boolean;
  waiting: string;
}

const EXPECTED: Record<ExternalWorkspaceSource, Expected> = {
  herdr: {
    capability: null,
    url: '/api/runners/local-sessions',
    key: ALL_TOOLS_KEY,
    refreshedBy: [undefined, 'herdr', 'orca', 'rex'],
    refreshedByDevice: true,
    waiting: 'herdr: claude czeka',
  },
  orca: {
    capability: 'orca-import',
    url: '/api/runners/local-sessions?source=orca',
    key: [...ALL_TOOLS_KEY, 'orca'],
    refreshedBy: [undefined, 'orca'],
    refreshedByDevice: false,
    waiting: 'Orca: claude czeka',
  },
  rex: { capability: 'rex', url: '/api/runners/local-sessions?source=rex', key: [...ALL_TOOLS_KEY, 'rex'], refreshedBy: ['rex'], refreshedByDevice: false, waiting: 'Rex: claude czeka' },
};

function mountHook(source: ExternalWorkspaceSource) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  renderHook(() => useToolSessions(source), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return invalidate;
}

afterEach(() => {
  cleanup();
  h.features.clear();
  h.capabilities.clear();
  h.handlers.clear();
  h.get.mockClear();
});

describe.each(EXTERNAL_WORKSPACE_SOURCES)('workspace tool %s (D54)', (source) => {
  const expected = EXPECTED[source];

  it('asks for nothing while its own experimental feature is off', () => {
    for (const other of EXTERNAL_WORKSPACE_SOURCES) if (other !== source) h.features.add(other);
    if (expected.capability) h.capabilities.add(expected.capability);
    mountHook(source);
    expect(h.get).not.toHaveBeenCalled();
  });

  it('asks an older server only when the tool needs no capability', () => {
    h.features.add(source);
    mountHook(source);
    expect(h.get).toHaveBeenCalledTimes(expected.capability === null ? 1 : 0);
  });

  it('reads its own list', () => {
    h.features.add(source);
    if (expected.capability) h.capabilities.add(expected.capability);
    mountHook(source);
    expect(h.get.mock.calls.map(([url]) => url)).toEqual([expected.url]);
    expect(toolSessionsKey('o1', source)).toEqual(expected.key);
  });

  it('refreshes on the events it listens to', () => {
    const invalidate = mountHook(source);
    const refreshedBy = [undefined, ...EXTERNAL_WORKSPACE_SOURCES].filter((changed) => {
      invalidate.mockClear();
      h.handlers.get('runner.local_sessions.changed')!(changed ? { source: changed } : {});
      return invalidate.mock.calls.length > 0;
    });
    expect(refreshedBy).toEqual(expected.refreshedBy);
    invalidate.mockClear();
    h.handlers.get('runner.device.changed')!({});
    expect(invalidate.mock.calls).toEqual(expected.refreshedByDevice ? [[{ queryKey: expected.key }]] : []);
  });

  it('turns only its own blocked sessions into notices that open them', () => {
    const session = (from: ExternalWorkspaceSource, status: LocalSession['status']): LocalSession => ({
      id: `${from}:local:${status}`,
      source: from,
      workspace: 'local',
      paneId: 'p',
      workspaceId: 'w',
      tabId: 't',
      agent: 'claude',
      title: 'Fix login',
      status,
      cwd: null,
      focused: false,
    });
    const sessions = EXTERNAL_WORKSPACE_SOURCES.flatMap((from) => [session(from, 'blocked'), session(from, 'working')]);
    const devices: DeviceLocalSessions[] = [{ deviceId: 'd1', deviceName: 'Laptop', online: true, available: true, error: null, updatedAt: null, sessions }];
    const id = `${source}:local:blocked`;
    const link = `/${source}/d1/${source}%3Alocal%3Ablocked`;
    expect(blockedNotices(source, devices, new Date('2026-12-02T08:00:00Z'))).toEqual([
      { key: `${source}:d1:${id}`, kind: source, sticky: true, title: expected.waiting, body: 'Fix login · Laptop', link, createdAt: '2026-12-02T08:00:00.000Z' },
    ]);
    expect(toolSessionLink(source, 'd1', id)).toBe(link);
  });
});
