import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Download, GitBranch, Laptop, RefreshCw, Search, SquareTerminal } from 'lucide-react';
import type { ClaudeCliSession, Device, Id } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Button, EmptyState, Field, FullPageSpinner, Input, PageHeader, Select, toast } from '@/ui';
import { useClaudeSessions, useDevices, useImportAgents, useImportClaudeSession } from './api';

const RELATIVE = new Intl.RelativeTimeFormat('pl', { numeric: 'auto' });
/** the next unit and how many of the current one make it */
const STEPS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['hour', 60],
  ['day', 24],
  ['week', 7],
  ['month', 4.35],
  ['year', 12],
];

/** „5 minut temu”, „wczoraj”, „3 tygodnie temu” */
export function lastActivity(iso: string | null, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return 'nieznana data';
  let value = (t - now) / 60_000;
  let unit: Intl.RelativeTimeFormatUnit = 'minute';
  for (const [next, size] of STEPS) {
    if (Math.abs(value) < size) break;
    value /= size;
    unit = next;
  }
  return RELATIVE.format(Math.round(value), unit);
}

/** own devices first online, then by name (only the owner may read their Claude Code history) */
export function importDevices(devices: readonly Device[], userId: Id): Device[] {
  return devices.filter((d) => d.ownerId === userId && !d.revokedAt).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'pl'));
}

export function matchesSession(s: ClaudeCliSession, query: string): boolean {
  const q = query.trim().toLocaleLowerCase('pl');
  if (!q) return true;
  return [s.title, s.projectPath, s.gitBranch].some((v) => v?.toLocaleLowerCase('pl').includes(q));
}

/**
 * /import/claude-code (PLQ-436): conversations of Claude Code CLI on one of my devices. The list is
 * read on the device while this page is open; importing copies one conversation into a new DM tab
 * with the chosen agent (read-only until „Kontynuuj w Hive5”).
 */
export function ClaudeImportPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const devices = useDevices();
  const own = useMemo(() => importDevices(devices.data ?? [], user.id), [devices.data, user.id]);
  const [picked, setPicked] = useState<Id | null>(null);
  const device = own.find((d) => d.id === picked) ?? own.find((d) => d.online) ?? own[0] ?? null;
  // PLQ-421: a server without the import (older than PLQ-436) says so instead of failing each request
  const supported = useServerCapability('claude-code-import') !== false;
  const sessions = useClaudeSessions(supported && device?.online ? device.id : null);
  const agents = useImportAgents();
  const [agentId, setAgentId] = useState<Id | null>(null);
  const agent = agents.data?.find((a) => a.id === agentId) ?? agents.data?.[0] ?? null;
  const [query, setQuery] = useState('');
  const importer = useImportClaudeSession();
  const list = (sessions.data?.sessions ?? []).filter((s) => matchesSession(s, query));
  const now = Date.now();

  const runImport = (s: ClaudeCliSession) => {
    if (!device || !agent) return;
    importer.mutate(
      { deviceId: device.id, sessionId: s.id, agentId: agent.id },
      {
        onSuccess: (r) => {
          toast.success(r.truncated ? 'Zaimportowano najnowsze wiadomości rozmowy' : 'Zaimportowano rozmowę', {
            description: `Rozmowa z ${agent.name} — tylko do podglądu, dopóki nie klikniesz „Kontynuuj w Hive5”.`,
          });
          void navigate({ to: '/chat/$channelId', params: { channelId: r.channelId }, search: { c: r.conversationId } as never });
        },
        onError: (err) => toast.error('Nie udało się zaimportować rozmowy', { description: (err as Error).message }),
      },
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader
        icon={<SquareTerminal />}
        title="Importuj z Claude Code"
        description="Rozmowy z Claude Code CLI na Twoim urządzeniu. Na serwer trafia tylko ta, którą zaimportujesz."
        actions={
          supported && device?.online ? (
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} loading={sessions.isFetching} onClick={() => void sessions.refetch()}>
              Odśwież
            </Button>
          ) : null
        }
      />
      {!supported ? (
        <EmptyState icon={<SquareTerminal />} title="Serwer nie obsługuje importu" description="Ten serwer Hive5 jest starszy niż import rozmów z Claude Code — zaktualizuj serwer." />
      ) : devices.isLoading ? (
        <FullPageSpinner />
      ) : !own.length ? (
        <EmptyState
          icon={<Laptop />}
          title="Nie masz połączonego urządzenia"
          description="Rozmowy Claude Code czyta Hive5 Core na Twoim komputerze. Połącz go w Ustawienia → Urządzenia."
          action={
            <Button variant="primary" size="sm" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })}>
              Otwórz Urządzenia
            </Button>
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Urządzenie">
                {(p) => (
                  <Select {...p} value={device?.id ?? ''} onChange={(e) => setPicked(e.target.value)}>
                    {own.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                        {d.online ? '' : ' (offline)'}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Kontynuuj z agentem" help="Powstanie nowa karta w Twojej rozmowie z tym agentem.">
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
              <EmptyState
                size="sm"
                icon={<Laptop />}
                title={`${device?.name ?? 'Urządzenie'} jest offline`}
                description="Włącz na nim aplikację Hive5 (albo hive5-core), a lista rozmów pojawi się tutaj."
              />
            ) : sessions.isLoading ? (
              <FullPageSpinner />
            ) : sessions.isError ? (
              <EmptyState size="sm" icon={<SquareTerminal />} title="Nie udało się odczytać rozmów" description={(sessions.error as Error).message} />
            ) : !sessions.data?.sessions.length ? (
              <EmptyState size="sm" icon={<SquareTerminal />} title="Brak rozmów Claude Code" description="Na tym urządzeniu nie ma jeszcze rozmów z Claude Code CLI (~/.claude/projects)." />
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj po tytule, folderze albo gałęzi" aria-label="Szukaj rozmów" className="pl-9" />
                </div>
                {!list.length ? (
                  <p className="py-6 text-center text-sm text-muted">Nic nie pasuje do „{query.trim()}”.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                    {list.map((s) => (
                      <li key={s.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-fg">{s.title ?? 'Rozmowa bez tytułu'}</p>
                          <p className="truncate font-mono text-xs text-muted" title={s.projectPath ?? undefined}>
                            {s.projectPath ?? 'folder nieznany'}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                            <span>{lastActivity(s.lastActivityAt, now)}</span>
                            <span aria-hidden>·</span>
                            <span className="tabular-nums">{s.messageCount} wiadomości</span>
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
                          size="sm"
                          variant="outline"
                          icon={<Download className="size-4" />}
                          disabled={!agent || importer.isPending}
                          loading={importer.isPending && importer.variables?.sessionId === s.id}
                          onClick={() => runImport(s)}
                          className="self-start sm:self-center"
                        >
                          Importuj
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-muted">
                  Hive5 tylko czyta pliki Claude Code — niczego w nich nie zmienia. Kontynuacja działa na tym urządzeniu, w folderze rozmowy, na Twoim limicie Claude.
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
