import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Download, GitBranch, Laptop, RefreshCw, SquareTerminal } from 'lucide-react';
import type { ClaudeCliSession, Device, Id } from '@hive/contracts';
import { compareText, formatRelative, getLocale, useBreadcrumbTail, useServerCapability, useSession } from '@/shell';
import { Button, EmptyState, Field, FullPageSpinner, PageHeader, SearchField, Select, toast } from '@/ui';
import { useClaudeSessions, useDevices, useImportAgents, useImportClaudeSession } from './api';
import { runnersMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = runnersMessages;

const STEPS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['hour', 60],
  ['day', 24],
  ['week', 7],
  ['month', 4.35],
  ['year', 12],
];

export function lastActivity(iso: string | null, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return tr('import.unknownDate');
  let value = (t - now) / 60_000;
  let unit: Intl.RelativeTimeFormatUnit = 'minute';
  for (const [next, size] of STEPS) {
    if (Math.abs(value) < size) break;
    value /= size;
    unit = next;
  }
  return formatRelative(Math.round(value), unit);
}

export function importDevices(devices: readonly Device[], userId: Id): Device[] {
  return devices.filter((d) => d.ownerId === userId && !d.revokedAt).sort((a, b) => Number(b.online) - Number(a.online) || compareText(a.name, b.name));
}

export function matchesSession(s: ClaudeCliSession, query: string): boolean {
  const q = query.trim().toLocaleLowerCase(getLocale());
  if (!q) return true;
  return [s.title, s.projectPath, s.gitBranch].some((v) => v?.toLocaleLowerCase(getLocale()).includes(q));
}

export function ClaudeImportPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const devices = useDevices();
  const own = useMemo(() => importDevices(devices.data ?? [], user.id), [devices.data, user.id]);
  const [picked, setPicked] = useState<Id | null>(null);
  const device = own.find((d) => d.id === picked) ?? own.find((d) => d.online) ?? own[0] ?? null;
  const supported = useServerCapability('claude-code-import') !== false;
  const sessions = useClaudeSessions(supported && device?.online ? device.id : null);
  const agents = useImportAgents();
  const [agentId, setAgentId] = useState<Id | null>(null);
  const agent = agents.data?.find((a) => a.id === agentId) ?? agents.data?.[0] ?? null;
  const [query, setQuery] = useState('');
  const importer = useImportClaudeSession();
  const list = (sessions.data?.sessions ?? []).filter((s) => matchesSession(s, query));
  const now = Date.now();
  useBreadcrumbTail(tr('import.title'));

  const runImport = (s: ClaudeCliSession) => {
    if (!device || !agent) return;
    importer.mutate(
      { deviceId: device.id, sessionId: s.id, agentId: agent.id },
      {
        onSuccess: (r) => {
          toast.success(r.truncated ? tr('import.importedLatest') : tr('import.imported'), {
            description: tr('import.importedHint', { agent: agent.name }),
          });
          void navigate({ to: '/chat/$channelId', params: { channelId: r.channelId }, search: { c: r.conversationId } as never });
        },
        onError: (err) => toast.error(tr('import.failed'), { description: errorMessage(err) }),
      },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="narrow"
        title={tr('import.title')}
        description={tr('import.description')}
        actions={
          supported && device?.online ? (
            <Button variant="secondary" icon={<RefreshCw className="size-4" />} loading={sessions.isFetching} onClick={() => void sessions.refetch()}>
              {tr('refresh')}
            </Button>
          ) : null
        }
      />
      {!supported ? (
        <EmptyState icon={<SquareTerminal />} title={tr('import.unsupported')} description={tr('import.unsupportedHint')} />
      ) : devices.isLoading ? (
        <FullPageSpinner />
      ) : !own.length ? (
        <EmptyState
          icon={<Laptop />}
          title={tr('import.noDevice')}
          description={tr('import.noDeviceHint')}
          action={
            <Button variant="primary" size="sm" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })}>
              {tr('import.openDevices')}
            </Button>
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-5 p-4 sm:px-6">
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label={tr('import.device')}>
                {(p) => (
                  <Select {...p} value={device?.id ?? ''} onChange={(e) => setPicked(e.target.value)}>
                    {own.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.online ? d.name : `${d.name} (${tr('devices.offline')})`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label={tr('import.agent')} help={tr('import.agentHelp')}>
                {(p) => (
                  <Select {...p} value={agent?.id ?? ''} disabled={!agents.data?.length} onChange={(e) => setAgentId(e.target.value)}>
                    {(agents.data ?? []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            {!device?.online ? (
              <EmptyState size="sm" icon={<Laptop />} title={tr('import.offline', { name: device?.name ?? tr('import.device') })} description={tr('import.offlineHint')} />
            ) : sessions.isLoading ? (
              <FullPageSpinner />
            ) : sessions.isError ? (
              <EmptyState size="sm" icon={<SquareTerminal />} title={tr('import.readFailed')} description={errorMessage(sessions.error)} />
            ) : !sessions.data?.sessions.length ? (
              <EmptyState size="sm" icon={<SquareTerminal />} title={tr('import.empty')} description={tr('import.emptyHint')} />
            ) : (
              <>
                <SearchField value={query} onChange={setQuery} placeholder={tr('import.search')} label={tr('import.searchLabel')} />
                {!list.length ? (
                  <p className="py-6 text-center text-sm text-muted">{tr('import.noMatch', { query: query.trim() })}</p>
                ) : (
                  <ul role="list" className="-mt-1">
                    {list.map((s) => (
                      <li key={s.id} className="flex min-h-15 flex-col gap-2 border-b border-line py-2.5 sm:flex-row sm:items-center sm:gap-3.5">
                        <div className="min-w-0 flex-1 leading-snug">
                          <p className="truncate font-medium text-ink">{s.title ?? tr('import.untitled')}</p>
                          <p className="truncate font-mono text-[11px] text-muted" title={s.projectPath ?? undefined}>
                            {s.projectPath ?? tr('import.unknownFolder')}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-subtle">
                            <span>{lastActivity(s.lastActivityAt, now)}</span>
                            <span aria-hidden>·</span>
                            <span className="tabular-nums">{tr('import.messages', { count: s.messageCount })}</span>
                            {s.gitBranch && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="inline-flex items-center gap-1">
                                  <GitBranch className="size-3" aria-hidden />
                                  {s.gitBranch}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          icon={<Download className="size-4" />}
                          disabled={!agent || importer.isPending}
                          loading={importer.isPending && importer.variables?.sessionId === s.id}
                          onClick={() => runImport(s)}
                          className="self-start sm:self-center"
                        >
                          {tr('import.import')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-muted">{tr('import.footer')}</p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
