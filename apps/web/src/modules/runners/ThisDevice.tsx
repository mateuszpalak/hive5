import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CheckCircle2, Copy, Cpu, FileText, FolderOpen, Link2, Link2Off, RefreshCw, Sparkles, SquareTerminal, TriangleAlert } from 'lucide-react';
import type { Device, PairingStartResponse } from '@hive/contracts';
import { platform, useSession, runnerStateLabel, type LocalCoreSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Markdown, Select, Spinner, StatusDot, Switch, toast } from '@/ui';
import { pairingApi, runnerKeys, useLocalClaude, useLocalCore, useLocalRunner, useProjects, useRevokeDevice } from './api';
import { osLabel, pairThisDevice, PairingCancelled } from './pairing';

const copy = (text: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success('Skopiowano'))
    .catch(() => toast.error('Nie udało się skopiować'));

/**
 * Ustawienia → Urządzenia → "To urządzenie" (desktop app only): one-click pairing, sharing the
 * device as a runner, local Claude Code login, project → local repository mapping, background mode.
 */
export function ThisDeviceCard({ devices, memberName }: { devices: Device[]; memberName: (id: string) => string }) {
  const local = useLocalCore();
  const qc = useQueryClient();
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const revoke = useRevokeDevice();

  if (!platform.core.available) return null;
  if (local.isLoading) {
    return (
      <Card className="flex justify-center p-6">
        <Spinner />
      </Card>
    );
  }
  const info = local.data?.info ?? null;
  const binding = local.data?.device ?? null;
  const device = binding ? (devices.find((d) => d.id === binding.deviceId) ?? null) : null;
  const paired = Boolean(local.data?.paired && binding && device);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['runners'] });

  const coreBadge = info?.connected ? (
    <Badge tone="success">Hive5 Core {info.version ?? ''}</Badge>
  ) : (
    <Badge tone={info?.installed ? 'warning' : 'neutral'}>{info?.installed ? 'Hive5 Core nie działa' : 'Brak Hive5 Core'}</Badge>
  );

  return (
    <Card>
      <CardHeader
        title="To urządzenie"
        description="Agenci mogą pracować na tym komputerze: na Twoich lokalnych repozytoriach, z Twoim logowaniem Claude Code i jego limitami."
        actions={
          <Button size="icon-sm" variant="ghost" aria-label="Odśwież" onClick={refresh}>
            <RefreshCw className="size-4" />
          </Button>
        }
      />
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Cpu className="size-4 text-muted" />
          <span className="font-medium">{device?.name ?? 'Ten komputer'}</span>
          {coreBadge}
          {device && <Badge tone={device.online ? 'success' : 'neutral'}>{device.online ? 'Widoczne dla serwera' : 'Offline na serwerze'}</Badge>}
        </div>
        {info?.error && !info.connected && (
          <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <span className="min-w-0 flex-1">{info.error}</span>
            {info.installed && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void platform.core.start().then(refresh, (err: Error) => toast.error('Nie udało się uruchomić Hive5 Core', { description: err.message }))}
              >
                Uruchom
              </Button>
            )}
          </p>
        )}

        {!paired ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border p-3">
            <p className="min-w-0 flex-1 text-sm text-muted">
              {binding && !device ? 'To urządzenie zostało usunięte z Twojego konta — sparuj je ponownie.' : 'Sparuj to urządzenie ze swoim kontem, aby agenci mogli uruchamiać się lokalnie.'}
            </p>
            <Button variant="primary" icon={<Link2 className="size-4" />} disabled={!info?.connected && !info?.installed} onClick={() => setPairing(true)}>
              Sparuj to urządzenie
            </Button>
          </div>
        ) : (
          <PairedSettings
            device={device!}
            shareDevice={info?.settings.shareDevice ?? false}
            keepRunning={info?.settings.keepRunning ?? true}
            memberName={memberName}
            onUnpair={() => setUnpairing(true)}
          />
        )}
        <LocalClaude />
        {info?.connected && <LocalSessions />}
      </div>
      {pairing && <PairThisDeviceDialog onClose={() => setPairing(false)} onDone={refresh} />}
      <ConfirmDialog
        open={unpairing}
        onClose={() => setUnpairing(false)}
        danger
        title="Odłączyć to urządzenie?"
        description="Agenci przestaną działać na tym komputerze, token urządzenia zostanie usunięty z pęku kluczy i unieważniony na serwerze."
        confirmLabel="Odłącz"
        loading={revoke.isPending}
        onConfirm={async () => {
          try {
            await platform.core.disableRunner(true).catch(() => null);
            if (device) await revoke.mutateAsync(device.id);
            await platform.setLocalDevice(null);
            toast.success('Odłączono urządzenie');
            setUnpairing(false);
            refresh();
          } catch (err) {
            toast.error('Nie udało się odłączyć', { description: (err as Error).message });
          }
        }}
      />
    </Card>
  );
}

function PairedSettings({
  device,
  shareDevice,
  keepRunning,
  memberName,
  onUnpair,
}: {
  device: Device;
  shareDevice: boolean;
  keepRunning: boolean;
  memberName: (id: string) => string;
  onUnpair: () => void;
}) {
  const qc = useQueryClient();
  const runner = useLocalRunner(true);
  const [busy, setBusy] = useState(false);
  const state = runnerStateLabel(shareDevice ? runner.data?.state : 'disabled');
  const server = platform.serverUrl();

  const toggleShare = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) await platform.core.configureRunner({ server, enable: true });
      else await platform.core.disableRunner(false);
      toast.success(on ? 'Urządzenie jest udostępniane' : 'Urządzenie nie jest już udostępniane');
    } catch (err) {
      toast.error('Nie udało się zmienić', { description: (err as Error).message });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['runners'] });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <Switch checked={shareDevice} onChange={(v) => void toggleShare(v)} disabled={busy} label="Udostępniaj to urządzenie" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">Udostępniaj to urządzenie</p>
          <p className="text-muted">Przebiegi agentów z runnerem „Moje urządzenie” lub „{device.name}” wykonują się na tym komputerze.</p>
          <p className="mt-1 flex flex-wrap items-center gap-2">
            <Badge tone={state.tone}>{state.label}</Badge>
            {shareDevice && runner.data?.activeRuns ? <Badge tone="info">Aktywne przebiegi: {runner.data.activeRuns}</Badge> : null}
            {shareDevice && runner.data?.lastError && <span className="text-xs text-danger">{runner.data.lastError}</span>}
          </p>
          {device.sharedWith.length > 0 && <p className="mt-1 text-xs text-muted">Udostępnione też: {device.sharedWith.map(memberName).join(', ')}</p>}
        </div>
      </div>
      <div className="flex items-start gap-3">
        <Switch
          checked={keepRunning}
          label="Działaj w tle po zamknięciu aplikacji"
          onChange={(v) =>
            void platform.core
              .setKeepRunning(v)
              .then(() => qc.invalidateQueries({ queryKey: runnerKeys.local }))
              .catch((err: Error) => toast.error('Nie udało się zapisać', { description: err.message }))
          }
        />
        <div className="text-sm">
          <p className="font-medium">Działaj w tle po zamknięciu aplikacji</p>
          <p className="text-muted">Rozpoczęte przebiegi kończą się, nawet gdy zamkniesz okno Hive5. Wyłączone: Hive5 Core zatrzymuje się razem z aplikacją.</p>
        </div>
      </div>
      <ProjectPaths projects={runner.data?.projects ?? {}} enabled={shareDevice} />
      <div className="flex justify-end">
        <Button size="sm" variant="ghost" icon={<Link2Off className="size-4" />} onClick={onUnpair}>
          Odłącz to urządzenie
        </Button>
      </div>
    </div>
  );
}

/** project → local repository path (runner.configure projects) */
function ProjectPaths({ projects, enabled }: { projects: Record<string, string>; enabled: boolean }) {
  const list = useProjects();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const value = (id: string) => draft[id] ?? projects[id] ?? '';

  const save = async (projectId: string, path: string | null) => {
    setSaving(projectId);
    try {
      if (path) await platform.core.checkRepoPath(path);
      await platform.core.configureRunner({ server: platform.serverUrl(), projects: { [projectId]: path }, enable: enabled });
      setDraft(({ [projectId]: _drop, ...rest }) => rest);
      toast.success(path ? 'Zapisano ścieżkę repozytorium' : 'Usunięto ścieżkę');
      void qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
    } catch (err) {
      toast.error('Nie udało się zapisać', { description: (err as Error).message });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div>
      <p className="text-sm font-medium">Projekty → lokalne repozytoria</p>
      <p className="mb-2 text-xs text-muted">Agent pracujący nad zadaniem projektu działa w tym katalogu (Twoje repozytorium git, Twoje uprawnienia git).</p>
      {list.isLoading ? (
        <Spinner />
      ) : (list.data ?? []).length === 0 ? (
        <p className="text-sm text-muted">Brak projektów w organizacji.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {(list.data ?? []).map((p) => {
            const v = value(p.id);
            const dirty = draft[p.id] !== undefined && draft[p.id] !== (projects[p.id] ?? '');
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="w-40 min-w-0 shrink-0">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  {p.settings.githubRepo && <p className="truncate text-xs text-muted">{p.settings.githubRepo}</p>}
                </div>
                <Input
                  className="min-w-48 flex-1 font-mono text-xs"
                  value={v}
                  placeholder="/ścieżka/do/repozytorium"
                  aria-label={`Ścieżka repozytorium projektu ${p.name}`}
                  onChange={(e) => setDraft((d) => ({ ...d, [p.id]: e.target.value }))}
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Wybierz folder"
                  onClick={() =>
                    void platform.core
                      .pickFolder(`Repozytorium projektu ${p.name}`)
                      .then((dir) => dir && setDraft((d) => ({ ...d, [p.id]: dir })))
                      .catch((err: Error) => toast.error('Nie udało się otworzyć wyboru folderu', { description: err.message }))
                  }
                >
                  <FolderOpen className="size-4" />
                </Button>
                {dirty ? (
                  <Button size="sm" variant="primary" loading={saving === p.id} onClick={() => void save(p.id, v.trim() || null)}>
                    Zapisz
                  </Button>
                ) : projects[p.id] ? (
                  <Button size="sm" variant="ghost" loading={saving === p.id} onClick={() => void save(p.id, null)}>
                    Usuń
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Local Claude Code login (`claude auth status`) */
function LocalClaude() {
  const status = useLocalClaude();
  const qc = useQueryClient();
  const s = status.data;
  return (
    <div className="rounded-lg bg-surface-2/60 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-muted" />
        <span className="font-medium">Claude Code na tym komputerze</span>
        {status.isLoading ? (
          <Spinner className="size-4" />
        ) : s?.loggedIn ? (
          <Badge tone="success">
            <CheckCircle2 className="mr-1 inline size-3" />
            Zalogowano{s.email ? `: ${s.email}` : ''}
            {s.plan ? ` (${s.plan})` : ''}
          </Badge>
        ) : (
          <Badge tone={s?.installed ? 'warning' : 'danger'}>{s?.installed ? 'Niezalogowany' : 'Nie zainstalowano'}</Badge>
        )}
        {s?.version && <span className="text-xs text-muted">v{s.version}</span>}
        <Button size="icon-sm" variant="ghost" aria-label="Sprawdź ponownie" className="ml-auto" onClick={() => void qc.invalidateQueries({ queryKey: runnerKeys.localClaude })}>
          <RefreshCw className="size-3.5" />
        </Button>
      </div>
      {s && !s.loggedIn && (
        <div className="mt-2 space-y-1 text-muted">
          {s.error && <p className="text-xs">{s.error}</p>}
          <p>{s.installed ? 'Zaloguj się kontem Claude w terminalu:' : 'Zainstaluj Claude Code, a potem zaloguj się:'} </p>
          <div className="flex items-center gap-2">
            <code className="rounded bg-surface px-2 py-1 font-mono text-xs">{s.installed ? 'claude auth login' : 'npm install -g @anthropic-ai/claude-code && claude auth login'}</code>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Kopiuj polecenie"
              onClick={() => copy(s.installed ? 'claude auth login' : 'npm install -g @anthropic-ai/claude-code && claude auth login')}
            >
              <Copy className="size-3.5" />
            </Button>
          </div>
          <p className="text-xs">Agenci na tym urządzeniu używają Twojego logowania i Twoich limitów Claude.</p>
        </div>
      )}
    </div>
  );
}

type PairStep = { kind: 'starting' } | { kind: 'confirm'; pairing: PairingStartResponse } | { kind: 'activating' } | { kind: 'error'; message: string };

/** One-click pairing of this desktop: the app asks, the user confirms the code, the token goes to the keychain. */
function PairThisDeviceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { user } = useSession();
  const [step, setStep] = useState<PairStep>({ kind: 'starting' });
  const [name, setName] = useState('');
  const confirmRef = useRef<((name: string | null) => void) | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const local = await platform.core.deviceInfo().catch(() => ({ hostname: null, os: '', arch: '' }));
        const info = await platform.core.info().catch(() => null);
        const suggested = local.hostname ?? `Komputer ${user.name}`;
        setName(suggested);
        const device = await pairThisDevice(pairingApi, {
          name: suggested,
          os: osLabel(local.os),
          ...(info?.version ? { runnerVersion: info.version } : {}),
          confirm: (pairing) =>
            new Promise((resolve) => {
              confirmRef.current = resolve;
              setStep({ kind: 'confirm', pairing });
            }),
          activate: async ({ device, token }) => {
            setStep({ kind: 'activating' });
            await platform.core.start().catch(() => {});
            await platform.core.configureRunner({ server: platform.serverUrl(), deviceToken: token, enable: true });
            await platform.setLocalDevice({ serverUrl: platform.serverUrl(), deviceId: device.id, name: device.name });
          },
        });
        toast.success(`Sparowano „${device.name}”`, { description: 'Agenci mogą teraz działać na tym komputerze.' });
        onDone();
        onClose();
      } catch (err) {
        if (err instanceof PairingCancelled) onClose();
        else setStep({ kind: 'error', message: (err as Error).message });
      }
    })();
    // runs once per dialog
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    if (confirmRef.current) confirmRef.current(null);
    else onClose();
  };

  return (
    <Dialog
      open
      onClose={cancel}
      title="Sparuj to urządzenie"
      footer={
        step.kind === 'confirm' ? (
          <>
            <Button variant="ghost" onClick={cancel}>
              Anuluj
            </Button>
            <Button variant="primary" disabled={!name.trim()} onClick={() => confirmRef.current?.(name)}>
              Potwierdź parowanie
            </Button>
          </>
        ) : step.kind === 'error' ? (
          <Button variant="primary" onClick={onClose}>
            Zamknij
          </Button>
        ) : null
      }
    >
      {step.kind === 'starting' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> Przygotowuję parowanie…
        </p>
      )}
      {step.kind === 'confirm' && (
        <div className="space-y-4 text-sm">
          <p>
            Potwierdź, że to Ty parujesz ten komputer ze swoim kontem <span className="font-medium">{user.email}</span>. Kod parowania:
          </p>
          <p className="text-center font-mono text-2xl font-semibold tracking-widest">{step.pairing.userCode}</p>
          <Field label="Nazwa urządzenia">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} data-autofocus />}</Field>
          <p className="text-xs text-muted">Token urządzenia zostanie zapisany w pęku kluczy systemu i przekazany lokalnemu Hive5 Core.</p>
        </div>
      )}
      {step.kind === 'activating' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> Uruchamiam runner urządzenia…
        </p>
      )}
      {step.kind === 'error' && <p className="text-sm text-danger">{step.message}</p>}
    </Dialog>
  );
}

const SESSION_STATUS: Record<LocalCoreSession['status'], { label: string; dot: 'working' | 'blocked' | 'done' | 'idle' }> = {
  working: { label: 'Pracuje', dot: 'working' },
  blocked: { label: 'Czeka na zgodę', dot: 'blocked' },
  done: { label: 'Gotowe', dot: 'done' },
  idle: { label: 'Bezczynna', dot: 'idle' },
  error: { label: 'Błąd', dot: 'blocked' },
};

/** Sessions of the local daemon (Hive5 runs on this device and local agents/terminals). */
function LocalSessions() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const sessions = useQuery({ queryKey: [...runnerKeys.local, 'sessions'], queryFn: () => platform.core.listSessions(), refetchInterval: 10_000 });
  useEffect(() => {
    let off: (() => void) | null = null;
    let cancelled = false;
    void platform.core
      .onEvent((e) => {
        if (e.type === 'session.status' || e.type === 'session.created' || e.type === 'session.exited' || e.type.startsWith('approval.'))
          void qc.invalidateQueries({ queryKey: [...runnerKeys.local, 'sessions'] });
      })
      .then((u) => (cancelled ? u() : (off = u)));
    return () => {
      cancelled = true;
      off?.();
    };
  }, [qc]);
  const list = sessions.data ?? [];
  const [terminal, setTerminal] = useState<LocalCoreSession | null>(null);
  const [transcript, setTranscript] = useState<LocalCoreSession | null>(null);
  const [starting, setStarting] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <p className="flex-1 text-sm font-medium">Sesje na tym urządzeniu</p>
        <Button size="sm" variant="ghost" icon={<SquareTerminal className="size-4" />} onClick={() => setStarting(true)}>
          Nowy terminal
        </Button>
      </div>
      {list.length === 0 && <p className="text-xs text-muted">Brak aktywnych sesji.</p>}
      <ul className={list.length ? 'divide-y divide-border rounded-lg border border-border' : 'hidden'}>
        {list.map((s) => {
          const st = SESSION_STATUS[s.status];
          const fromHive = s.labels['hive.source'] === 'runner';
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <StatusDot status={st.dot} />
              <span className="min-w-0 flex-1 truncate">
                {s.name ?? (s.kind === 'terminal' ? 'Terminal' : 'Agent')}
                <span className="ml-2 font-mono text-xs text-muted">{s.cwd}</span>
              </span>
              <Badge tone={s.status === 'blocked' ? 'warning' : s.status === 'error' ? 'danger' : 'neutral'}>{st.label}</Badge>
              {fromHive && s.labels['hive.runId'] && (
                <button type="button" className="text-xs text-link" onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: s.labels['hive.runId']! } })}>
                  przebieg
                </button>
              )}
              {s.kind === 'terminal' ? (
                <Button size="sm" variant="ghost" icon={<SquareTerminal className="size-4" />} onClick={() => setTerminal(s)}>
                  Otwórz
                </Button>
              ) : (
                <Button size="sm" variant="ghost" icon={<FileText className="size-4" />} onClick={() => setTranscript(s)}>
                  Transkrypt
                </Button>
              )}
              {!fromHive &&
                s.pendingApprovals.map((a) => (
                  <span key={a.requestId} className="flex w-full items-center gap-2 pl-5 text-xs">
                    <span className="min-w-0 flex-1 truncate">{a.title}</span>
                    {(['allow', 'deny'] as const).map((decision) => (
                      <Button
                        key={decision}
                        size="sm"
                        variant={decision === 'allow' ? 'primary' : 'ghost'}
                        onClick={() =>
                          void platform.core
                            .call('session.approve', { sessionId: s.id, requestId: a.requestId, decision, decidedBy: 'desktop' })
                            .then(() => qc.invalidateQueries({ queryKey: [...runnerKeys.local, 'sessions'] }))
                            .catch((err: Error) => toast.error('Nie udało się zapisać decyzji', { description: err.message }))
                        }
                      >
                        {decision === 'allow' ? 'Zezwól' : 'Odmów'}
                      </Button>
                    ))}
                  </span>
                ))}
            </li>
          );
        })}
      </ul>
      {terminal && (
        <Dialog open onClose={() => setTerminal(null)} title={terminal.name ?? 'Terminal'} description={terminal.cwd} size="xl">
          <div className="h-[60vh]">
            <Suspense fallback={<Spinner />}>
              <LazyTerminal sessionId={terminal.id} />
            </Suspense>
          </div>
        </Dialog>
      )}
      {transcript && <TranscriptDialog session={transcript} onClose={() => setTranscript(null)} />}
      {starting && (
        <NewTerminalDialog
          onClose={() => setStarting(false)}
          onStarted={(s) => {
            setStarting(false);
            void qc.invalidateQueries({ queryKey: [...runnerKeys.local, 'sessions'] });
            setTerminal(s);
          }}
        />
      )}
    </div>
  );
}

const LazyTerminal = lazy(() => import('./TerminalView').then((m) => ({ default: m.TerminalView })));

/** Transcript (markdown) of an agent session kept by the local daemon. */
function TranscriptDialog({ session, onClose }: { session: LocalCoreSession; onClose: () => void }) {
  const text = useQuery({ queryKey: [...runnerKeys.local, 'transcript', session.id], queryFn: () => platform.core.readTranscript(session.id) });
  return (
    <Dialog open onClose={onClose} title={`Transkrypt: ${session.name ?? 'Agent'}`} description={session.cwd} size="xl">
      <div className="max-h-[65vh] overflow-y-auto rounded-lg border border-border p-3 text-sm">
        {text.isLoading ? <Spinner /> : text.error ? <p className="text-danger">{(text.error as Error).message}</p> : <Markdown>{text.data || '_(pusty)_'}</Markdown>}
      </div>
    </Dialog>
  );
}

/** A terminal in one of the mapped project repositories (the daemon allows only those). */
function NewTerminalDialog({ onClose, onStarted }: { onClose: () => void; onStarted: (s: LocalCoreSession) => void }) {
  const runner = useLocalRunner(true);
  const projects = useProjects();
  const mapped = Object.entries(runner.data?.projects ?? {});
  const [cwd, setCwd] = useState(mapped[0]?.[1] ?? '');
  const [busy, setBusy] = useState(false);
  const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? id;
  const start = async () => {
    setBusy(true);
    try {
      onStarted(await platform.core.startTerminal({ cwd, cols: 100, rows: 30, name: 'Terminal' }));
    } catch (err) {
      toast.error('Nie udało się uruchomić terminala', { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Nowy terminal"
      description="Terminal z Twoją powłoką w lokalnym repozytorium projektu."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" disabled={!cwd} loading={busy} onClick={() => void start()}>
            Uruchom
          </Button>
        </>
      }
    >
      {mapped.length === 0 ? (
        <p className="text-sm text-muted">Najpierw przypisz lokalne repozytorium do projektu (sekcja „Projekty” wyżej).</p>
      ) : (
        <Field label="Katalog">
          {(p) => (
            <Select {...p} value={cwd} onChange={(e) => setCwd(e.target.value)}>
              {mapped.map(([id, path]) => (
                <option key={id} value={path}>
                  {name(id)} — {path}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </Dialog>
  );
}
