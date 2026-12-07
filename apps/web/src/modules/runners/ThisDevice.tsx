import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CheckCircle2, Copy, Cpu, FileText, FolderOpen, Link2, Link2Off, LogIn, RefreshCw, Sparkles, SquareTerminal, TriangleAlert } from 'lucide-react';
import type { Device, PairingStartResponse } from '@hive/contracts';
import { platform, useSession, runnerStateLabel, type LocalCoreSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, ListSection, Markdown, Select, Spinner, StatusDot, Switch, toast } from '@/ui';
import { pairingApi, runnerKeys, useClaudeLogin, useDeviceRepos, useLocalClaude, useLocalCore, useLocalRunner, useProjects, useRevokeDevice } from './api';
import { devicePathGroups, mappedDirectories, pathPatch, type DeviceMapping, type DevicePathRow } from './repo-paths';
import { osLabel, pairThisDevice, PairingCancelled } from './pairing';
import { runnersMessages } from './messages';

const { t, rich } = runnersMessages;

const copy = (text: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(t('copied')))
    .catch(() => toast.error(t('copyFailed')));

/**
 * Settings → Devices → "This device" (desktop app only): one-click pairing, sharing the
 * device as a runner, local Claude Code login, repository → local path mapping, background mode.
 */
export function ThisDeviceCard({ devices }: { devices: Device[] }) {
  const local = useLocalCore();
  const qc = useQueryClient();
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const revoke = useRevokeDevice();

  if (!platform.core.available) return null;
  if (local.isLoading) {
    return (
      <div className="flex justify-center rounded-xl bg-fill p-6">
        <Spinner />
      </div>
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
    <Badge tone={info?.installed ? 'warning' : 'neutral'}>{info?.installed ? t('this.coreDown') : t('this.noCore')}</Badge>
  );

  return (
    <ListSection
      title={t('this.title')}
      description={t('this.description')}
      actions={
        <Button size="icon" variant="ghost" aria-label={t('refresh')} title={t('refresh')} onClick={refresh}>
          <RefreshCw className="size-4" />
        </Button>
      }
    >
      {/* a flat section (D69): the device's settings in the faint well, nested lists on the surface */}
      <div className="space-y-4 rounded-xl bg-fill p-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Cpu className="size-4 text-muted" />
          <span className="font-medium">{device?.name ?? t('thisComputer')}</span>
          {coreBadge}
          {device && <Badge tone={device.online ? 'success' : 'neutral'}>{device.online ? t('this.visible') : t('this.offline')}</Badge>}
        </div>
        {info?.error && !info.connected && (
          <p className="flex items-start gap-2 rounded-lg border border-border-faint bg-surface px-3 py-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <span className="min-w-0 flex-1">{info.error}</span>
            {info.installed && (
              <Button size="sm" variant="outline" onClick={() => void platform.core.start().then(refresh, (err: Error) => toast.error(t('this.startFailed'), { description: err.message }))}>
                {t('this.start')}
              </Button>
            )}
          </p>
        )}

        {!paired ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border-strong p-3">
            <p className="min-w-0 flex-1 text-sm text-muted">{binding && !device ? t('this.removedFromAccount') : t('this.pairHint')}</p>
            <Button variant="primary" icon={<Link2 className="size-4" />} disabled={!info?.connected && !info?.installed} onClick={() => setPairing(true)}>
              {t('this.pair')}
            </Button>
          </div>
        ) : (
          <PairedSettings device={device!} shareDevice={info?.settings.shareDevice ?? false} keepRunning={info?.settings.keepRunning ?? true} onUnpair={() => setUnpairing(true)} />
        )}
        <LocalClaude />
        {info?.connected && <LocalSessions />}
      </div>
      {pairing && <PairThisDeviceDialog onClose={() => setPairing(false)} onDone={refresh} />}
      <ConfirmDialog
        open={unpairing}
        onClose={() => setUnpairing(false)}
        danger
        title={t('this.unpairTitle')}
        description={t('this.unpairDescription')}
        confirmLabel={t('this.unpair')}
        loading={revoke.isPending}
        onConfirm={async () => {
          try {
            await platform.core.disableRunner(true).catch(() => null);
            if (device) await revoke.mutateAsync(device.id);
            await platform.setLocalDevice(null);
            toast.success(t('this.unpaired'));
            setUnpairing(false);
            refresh();
          } catch (err) {
            toast.error(t('this.unpairFailed'), { description: (err as Error).message });
          }
        }}
      />
    </ListSection>
  );
}

function PairedSettings({ device, shareDevice, keepRunning, onUnpair }: { device: Device; shareDevice: boolean; keepRunning: boolean; onUnpair: () => void }) {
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
      toast.success(on ? t('this.sharing') : t('this.notSharing'));
    } catch (err) {
      toast.error(t('changeFailed'), { description: (err as Error).message });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['runners'] });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <Switch checked={shareDevice} onChange={(v) => void toggleShare(v)} disabled={busy} label={t('this.share')} />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">{t('this.share')}</p>
          <p className="text-muted">{t('this.shareHint', { name: device.name })}</p>
          <p className="mt-1 flex flex-wrap items-center gap-2">
            <Badge tone={state.tone}>{state.label}</Badge>
            {shareDevice && runner.data?.activeRuns ? <Badge tone="info">{t('this.activeRuns', { count: runner.data.activeRuns })}</Badge> : null}
            {shareDevice && runner.data?.lastError && <span className="text-xs text-danger">{runner.data.lastError}</span>}
          </p>
        </div>
      </div>
      <div className="flex items-start gap-3">
        <Switch
          checked={keepRunning}
          label={t('this.keepRunning')}
          onChange={(v) =>
            void platform.core
              .setKeepRunning(v)
              .then(() => qc.invalidateQueries({ queryKey: runnerKeys.local }))
              .catch((err: Error) => toast.error(t('saveFailed'), { description: err.message }))
          }
        />
        <div className="text-sm">
          <p className="font-medium">{t('this.keepRunning')}</p>
          <p className="text-muted">{t('this.keepRunningHint')}</p>
        </div>
      </div>
      <MaxRunsSetting current={runner.data?.maxConcurrentRuns ?? DEFAULT_MAX_RUNS} enabled={shareDevice} />
      <ProjectPaths mapping={{ projects: runner.data?.projects ?? {}, repos: runner.data?.repos }} enabled={shareDevice} />
      <div className="flex justify-end">
        <Button size="sm" variant="ghost" icon={<Link2Off className="size-4" />} onClick={onUnpair}>
          {t('this.unpairButton')}
        </Button>
      </div>
    </div>
  );
}

/** Hive5 Core's default and the choices offered (Core accepts 1…64; a larger stored value stays listed) */
export const DEFAULT_MAX_RUNS = 2;
export function maxRunsChoices(current: number): number[] {
  const base = Array.from({ length: 10 }, (_, i) => i + 1);
  return base.includes(current) ? base : [...base, current].sort((a, b) => a - b);
}

/**
 * D81: how many agent runs this computer takes at once (`runner.configure {maxConcurrentRuns}`,
 * stored in Hive5 Core's runner.json). One more is refused by the device as busy. Saving reconnects
 * the runner like a changed path; runs that are going keep going.
 */
export function MaxRunsSetting({ current, enabled }: { current: number; enabled: boolean }) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const save = async (n: number) => {
    setSaving(true);
    try {
      await platform.core.configureRunner({ server: platform.serverUrl(), maxConcurrentRuns: n, enable: enabled });
      toast.success(t('this.maxRunsSaved', { count: n }));
    } catch (err) {
      toast.error(t('saveFailed'), { description: (err as Error).message });
    } finally {
      setSaving(false);
      void qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
    }
  };
  return (
    <Field label={t('this.maxRuns')} help={t('this.maxRunsHint')}>
      {(p) => (
        <Select {...p} value={String(current)} disabled={saving} onChange={(e) => void save(Number(e.target.value))} className="w-full sm:w-60">
          {maxRunsChoices(current).map((n) => (
            <option key={n} value={n}>
              {n === DEFAULT_MAX_RUNS ? t('this.maxRunsDefault', { count: n }) : t('this.maxRunsOption', { count: n })}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/**
 * Local paths of the projects' repositories (PLQ-455, D36): one path per repository
 * (`runner.configure {repos}`); a project without repositories, an older server or an older Hive5
 * Core keep one path per project (`projects`), which is also the primary repository's fallback.
 */
function ProjectPaths({ mapping, enabled }: { mapping: DeviceMapping; enabled: boolean }) {
  const list = useProjects();
  const repos = useDeviceRepos();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const groups = devicePathGroups(list.data ?? [], repos.repos, mapping);
  const perRepo = groups.some((g) => g.rows.some((r) => r.kind === 'repo'));

  const save = async (row: DevicePathRow, path: string | null) => {
    setSaving(row.key);
    try {
      if (path) await platform.core.checkRepoPath(path);
      await platform.core.configureRunner({ server: platform.serverUrl(), ...pathPatch(row, path), enable: enabled });
      setDraft(({ [row.key]: _drop, ...rest }) => rest);
      toast.success(path ? t('paths.saved') : t('paths.removed'));
      void qc.invalidateQueries({ queryKey: runnerKeys.localRunner });
    } catch (err) {
      toast.error(t('saveFailed'), { description: (err as Error).message });
    } finally {
      setSaving(null);
    }
  };

  const pathRow = (row: DevicePathRow, nested: boolean) => {
    const v = draft[row.key] ?? row.path;
    const dirty = draft[row.key] !== undefined && draft[row.key] !== row.path;
    const what = row.kind === 'repo' ? t('paths.whatRepo', { label: row.label }) : t('paths.whatProject', { label: row.label });
    return (
      <div key={row.key} className={nested ? 'flex flex-wrap items-center gap-2 py-1' : 'flex flex-wrap items-center gap-2'}>
        <div className="w-40 min-w-0 shrink-0">
          <p className="flex min-w-0 items-center gap-1 text-sm font-medium">
            <span className="truncate">{row.label}</span>
            {row.primary && <Badge tone="neutral">{t('paths.primary')}</Badge>}
          </p>
          {row.detail && <p className="truncate text-xs text-muted">{row.detail}</p>}
        </div>
        <Input
          className="min-w-48 flex-1 font-mono text-xs"
          value={v}
          placeholder={row.fallback ?? t('paths.placeholder')}
          aria-label={t('paths.pathOf', { what })}
          onChange={(e) => setDraft((d) => ({ ...d, [row.key]: e.target.value }))}
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('paths.pickFolder')}
          onClick={() =>
            void platform.core
              .pickFolder(row.kind === 'repo' ? t('paths.pickRepo', { label: row.label }) : t('paths.pickProject', { label: row.label }))
              .then((dir) => dir && setDraft((d) => ({ ...d, [row.key]: dir })))
              .catch((err: Error) => toast.error(t('paths.pickFailed'), { description: err.message }))
          }
        >
          <FolderOpen className="size-4" />
        </Button>
        {dirty ? (
          <Button size="sm" variant="primary" loading={saving === row.key} onClick={() => void save(row, v.trim() || null)}>
            {t('save')}
          </Button>
        ) : row.path ? (
          <Button size="sm" variant="ghost" loading={saving === row.key} onClick={() => void save(row, null)}>
            {t('delete')}
          </Button>
        ) : null}
        {row.fallback && !dirty && <p className="w-full text-xs text-muted">{t('paths.fallback', { path: row.fallback })}</p>}
      </div>
    );
  };

  return (
    <div>
      <p className="text-sm font-medium">{perRepo ? t('paths.titleRepos') : t('paths.titleProjects')}</p>
      <p className="mb-2 text-xs text-muted">{perRepo ? t('paths.hintRepos') : t('paths.hintProjects')}</p>
      {list.isLoading || repos.isLoading ? (
        <Spinner />
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted">{t('paths.noProjects')}</p>
      ) : (
        <ul className="divide-y divide-border-faint rounded-lg border border-border-faint bg-surface">
          {groups.map((g) =>
            g.rows.length === 1 && g.rows[0]!.kind === 'project' ? (
              <li key={g.project.id} className="px-3 py-2">
                {pathRow(g.rows[0]!, false)}
              </li>
            ) : (
              <li key={g.project.id} className="px-3 py-2">
                <p className="mb-1 text-xs font-medium text-muted">{g.project.name}</p>
                {g.rows.map((row) => pathRow(row, true))}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

/** Local Claude Code login (`claude auth status`); "Log in to Claude" runs `claude auth login` here (PLQ-587) */
export function LocalClaude() {
  const status = useLocalClaude();
  const login = useClaudeLogin();
  const qc = useQueryClient();
  const s = status.data;
  const installCommand = 'npm install -g @anthropic-ai/claude-code && claude auth login';
  return (
    <div className="rounded-lg border border-border-faint bg-surface p-3 text-sm" data-testid="local-claude">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-muted" />
        <span className="font-medium">{t('claude.title')}</span>
        {status.isLoading ? (
          <Spinner className="size-4" />
        ) : s?.loggedIn ? (
          <Badge tone="success">
            <CheckCircle2 className="mr-1 inline size-3" />
            {t('claude.loggedIn')}
            {s.email ? `: ${s.email}` : ''}
            {s.plan ? ` (${s.plan})` : ''}
          </Badge>
        ) : (
          <Badge tone={s?.installed ? 'warning' : 'danger'}>{s?.installed ? t('claude.notLoggedIn') : t('claude.notInstalled')}</Badge>
        )}
        {s?.version && <span className="text-xs text-muted">v{s.version}</span>}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('claude.recheck')}
          className="ml-auto"
          disabled={login.running}
          onClick={() => void qc.invalidateQueries({ queryKey: runnerKeys.localClaude })}
        >
          <RefreshCw className="size-3.5" />
        </Button>
      </div>
      {s && !s.loggedIn && s.installed && (
        <div className="mt-2 space-y-2 text-muted">
          {s.error && !login.error && <p className="text-xs">{s.error}</p>}
          {login.running ? (
            <div className="flex flex-wrap items-center gap-2" role="status">
              <Spinner className="size-4" />
              <span className="min-w-0 flex-1">{t('claude.loginWaiting')}</span>
              <Button size="sm" variant="outline" onClick={login.cancel}>
                {t('claude.loginCancel')}
              </Button>
            </div>
          ) : (
            <>
              <p>{t('claude.loginHint')}</p>
              <Button size="sm" onClick={login.start}>
                <LogIn className="size-4" />
                {t('claude.loginButton')}
              </Button>
            </>
          )}
          {login.error && (
            <div className="space-y-1" role="alert">
              <p className="flex items-start gap-2 text-xs">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                <span className="min-w-0 flex-1">{t('claude.loginFailed', { message: login.error })}</span>
              </p>
              <p className="text-xs">{t('claude.loginTerminal')}</p>
              <CommandLine command="claude auth login" />
            </div>
          )}
          <p className="text-xs">{t('claude.limits')}</p>
        </div>
      )}
      {s && !s.installed && (
        <div className="mt-2 space-y-1 text-muted">
          {s.error && <p className="text-xs">{s.error}</p>}
          <p>{t('claude.install')}</p>
          <CommandLine command={installCommand} />
          <p className="text-xs">{t('claude.limits')}</p>
        </div>
      )}
    </div>
  );
}

/** a terminal command with a copy button (the fallback when the app cannot do it itself) */
function CommandLine({ command }: { command: string }) {
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 break-all rounded bg-surface px-2 py-1 font-mono text-xs">{command}</code>
      <Button size="icon-sm" variant="ghost" aria-label={t('claude.copyCommand')} onClick={() => copy(command)}>
        <Copy className="size-3.5" />
      </Button>
    </div>
  );
}

type PairStep = { kind: 'starting' } | { kind: 'confirm'; pairing: PairingStartResponse } | { kind: 'activating' } | { kind: 'error'; message: string };

/** One-click pairing of this desktop: the app asks, the user confirms the code, the token goes to the keychain. */
export function PairThisDeviceDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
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
        const suggested = local.hostname ?? t('pair.computerOf', { name: user.name });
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
        toast.success(t('pair.done', { name: device.name }), { description: t('pair.doneHint') });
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
      title={t('pair.title')}
      footer={
        step.kind === 'confirm' ? (
          <>
            <Button variant="ghost" onClick={cancel}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={!name.trim()} onClick={() => confirmRef.current?.(name)}>
              {t('pair.confirm')}
            </Button>
          </>
        ) : step.kind === 'error' ? (
          <Button variant="primary" onClick={onClose}>
            {t('close')}
          </Button>
        ) : null
      }
    >
      {step.kind === 'starting' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> {t('pair.preparing')}
        </p>
      )}
      {step.kind === 'confirm' && (
        <div className="space-y-4 text-sm">
          <p>{rich('pair.confirmText', { email: <span className="font-medium">{user.email}</span> })}</p>
          <p className="text-center font-mono text-2xl font-semibold tracking-widest">{step.pairing.userCode}</p>
          <Field label={t('deviceName')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} data-autofocus />}</Field>
          <p className="text-xs text-muted">{t('pair.keychain')}</p>
        </div>
      )}
      {step.kind === 'activating' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> {t('pair.activating')}
        </p>
      )}
      {step.kind === 'error' && <p className="text-sm text-danger">{step.message}</p>}
    </Dialog>
  );
}

const SESSION_DOT: Record<LocalCoreSession['status'], 'working' | 'blocked' | 'done' | 'idle'> = { working: 'working', blocked: 'blocked', done: 'done', idle: 'idle', error: 'blocked' };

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
        <p className="flex-1 text-sm font-medium">{t('sessions.title')}</p>
        <Button size="sm" variant="ghost" icon={<SquareTerminal className="size-4" />} onClick={() => setStarting(true)}>
          {t('sessions.newTerminal')}
        </Button>
      </div>
      {list.length === 0 && <p className="text-xs text-muted">{t('sessions.none')}</p>}
      <ul className={list.length ? 'divide-y divide-border-faint rounded-lg border border-border-faint bg-surface' : 'hidden'}>
        {list.map((s) => {
          const st = { label: t(`session.${s.status}`), dot: SESSION_DOT[s.status] };
          const fromHive = s.labels['hive.source'] === 'runner';
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <StatusDot status={st.dot} />
              <span className="min-w-0 flex-1 truncate">
                {s.name ?? (s.kind === 'terminal' ? t('sessions.terminal') : t('sessions.agent'))}
                <span className="ml-2 font-mono text-xs text-muted">{s.cwd}</span>
              </span>
              <Badge tone={s.status === 'blocked' ? 'warning' : s.status === 'error' ? 'danger' : 'neutral'}>{st.label}</Badge>
              {fromHive && s.labels['hive.runId'] && (
                <button type="button" className="text-xs text-link" onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: s.labels['hive.runId']! } })}>
                  {t('sessions.run')}
                </button>
              )}
              {s.kind === 'terminal' ? (
                <Button size="sm" variant="ghost" icon={<SquareTerminal className="size-4" />} onClick={() => setTerminal(s)}>
                  {t('sessions.open')}
                </Button>
              ) : (
                <Button size="sm" variant="ghost" icon={<FileText className="size-4" />} onClick={() => setTranscript(s)}>
                  {t('sessions.transcript')}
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
                            .approve(s.id, a.requestId, decision)
                            .then(() => qc.invalidateQueries({ queryKey: [...runnerKeys.local, 'sessions'] }))
                            .catch((err: Error) => toast.error(t('decisionFailed'), { description: err.message }))
                        }
                      >
                        {decision === 'allow' ? t('sessions.allow') : t('sessions.deny')}
                      </Button>
                    ))}
                  </span>
                ))}
            </li>
          );
        })}
      </ul>
      {terminal && (
        <Dialog open onClose={() => setTerminal(null)} title={terminal.name ?? t('sessions.terminal')} description={terminal.cwd} size="xl">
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
    <Dialog open onClose={onClose} title={t('sessions.transcriptOf', { name: session.name ?? t('sessions.agent') })} description={session.cwd} size="xl">
      <div className="max-h-[65vh] overflow-y-auto rounded-lg border border-border p-3 text-sm">
        {text.isLoading ? <Spinner /> : text.error ? <p className="text-danger">{(text.error as Error).message}</p> : <Markdown>{text.data || t('sessions.empty')}</Markdown>}
      </div>
    </Dialog>
  );
}

/** A terminal in one of the mapped project repositories (the daemon allows only those). */
function NewTerminalDialog({ onClose, onStarted }: { onClose: () => void; onStarted: (s: LocalCoreSession) => void }) {
  const runner = useLocalRunner(true);
  const projects = useProjects();
  const repos = useDeviceRepos();
  const mapped = mappedDirectories(projects.data ?? [], repos.repos ?? [], { projects: runner.data?.projects ?? {}, repos: runner.data?.repos });
  const [cwd, setCwd] = useState(mapped[0]?.path ?? '');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      onStarted(await platform.core.startTerminal({ cwd, cols: 100, rows: 30, name: t('sessions.terminal') }));
    } catch (err) {
      toast.error(t('terminal.startFailed'), { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('terminal.title')}
      description={t('terminal.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={!cwd} loading={busy} onClick={() => void start()}>
            {t('terminal.start')}
          </Button>
        </>
      }
    >
      {mapped.length === 0 ? (
        <p className="text-sm text-muted">{t('terminal.noPaths')}</p>
      ) : (
        <Field label={t('terminal.directory')}>
          {(p) => (
            <Select {...p} value={cwd} onChange={(e) => setCwd(e.target.value)}>
              {mapped.map((d) => (
                <option key={d.path} value={d.path}>
                  {d.label}: {d.path}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </Dialog>
  );
}
