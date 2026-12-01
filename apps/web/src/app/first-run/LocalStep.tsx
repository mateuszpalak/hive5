import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleDashed, CirclePause, ExternalLink, Play, RefreshCw } from 'lucide-react';
import { platform, type LocalServerStatus } from '@/platform';
import { Badge, Button, Spinner, type BadgeTone } from '@/ui';
import { firstRunMessages } from './messages';
import { StepHeader } from './StepHeader';

const DOCKER_INSTALL_URL = 'https://docs.docker.com/get-started/get-docker/';
const COMPOSE_INSTALL_URL = 'https://docs.docker.com/compose/install/';

type Chip = { tone: BadgeTone; label: string; icon?: ReactNode };

/** D15: a state is a chip with an icon and a word; nothing here waits for a person, so no amber. */
function dockerChip(status: LocalServerStatus | undefined, failed: boolean): Chip {
  const { t } = firstRunMessages;
  if (failed) return { tone: 'danger', label: t('local.state.error') };
  if (!status) return { tone: 'info', label: t('local.state.checking') };
  switch (status.state) {
    case 'dockerMissing':
      return { tone: 'warning', label: t('local.state.dockerMissing') };
    case 'composeMissing':
      return { tone: 'warning', label: t('local.state.composeMissing') };
    case 'dockerNotRunning':
      return { tone: 'warning', label: t('local.state.dockerNotRunning') };
    case 'error':
      return { tone: 'danger', label: t('local.state.error') };
    case 'unavailable':
      return { tone: 'neutral', label: t('local.state.unavailable'), icon: <CircleDashed aria-hidden /> };
    default:
      return { tone: 'success', label: t('local.state.ready') };
  }
}

function serverChip(status: LocalServerStatus, busy: boolean): Chip | null {
  const { t } = firstRunMessages;
  if (busy && status.state !== 'running') return { tone: 'info', label: t('local.state.starting') };
  switch (status.state) {
    case 'notSetUp':
      return { tone: 'neutral', label: t('local.state.notSetUp'), icon: <CircleDashed aria-hidden /> };
    case 'stopped':
      return { tone: 'neutral', label: t('local.state.stopped'), icon: <CirclePause aria-hidden /> };
    case 'starting':
      return { tone: 'info', label: t('local.state.starting') };
    case 'running':
      return { tone: 'success', label: t('local.state.running') };
    case 'unhealthy':
      return { tone: 'warning', label: t('local.state.unhealthy') };
    default:
      return null;
  }
}

function StateRow({ label, chip }: { label: string; chip: Chip }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="text-sm font-medium">{label}</span>
      <Badge tone={chip.tone}>
        {chip.icon}
        {chip.label}
      </Badge>
    </div>
  );
}

const DOCKER_PROBLEMS = new Set(['dockerMissing', 'composeMissing', 'dockerNotRunning', 'error', 'unavailable']);

/**
 * PLQ-527: run Hive5 on this computer through Docker (desktop, `platform.localServer`, PLQ-526).
 * Shows Docker's state, starts the server, then switches the app to it (`onConnected` reloads; the
 * sign-in page then asks for the first admin with the token read from this computer).
 */
export function LocalStep({ onBack, onConnected, pollMs }: { onBack: () => void; onConnected: () => void; pollMs: number }) {
  const { t } = firstRunMessages.useT();
  const status = useQuery({ queryKey: ['first-run', 'local-server'], queryFn: () => platform.localServer.status(), refetchInterval: pollMs, retry: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;

  async function connect(url: string) {
    setBusy(true);
    try {
      await platform.setServerUrl(url);
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  async function start() {
    setError(null);
    setBusy(true);
    try {
      const result = await platform.localServer.start();
      if (result.state === 'running') return await connect(result.url);
      void status.refetch();
      setError(result.state === 'error' ? result.message : t('local.notReady'));
    } catch (err) {
      setError(`${t('local.startFailed')}: ${err instanceof Error ? err.message : String(err)}`);
    }
    setBusy(false);
  }

  const docker = dockerChip(s, status.isError);
  const server = s && !DOCKER_PROBLEMS.has(s.state) ? serverChip(s, busy) : null;
  const inProgress = busy || s?.state === 'starting';
  const hint =
    s?.state === 'dockerMissing'
      ? t('local.hint.dockerMissing')
      : s?.state === 'composeMissing'
        ? t('local.hint.composeMissing')
        : s?.state === 'dockerNotRunning'
          ? t('local.hint.dockerNotRunning')
          : s?.state === 'unhealthy' && !busy
            ? t('local.hint.unhealthy')
            : null;
  const detail = s?.state === 'dockerNotRunning' || s?.state === 'unhealthy' ? s.detail : s?.state === 'error' ? s.message : status.isError ? String((status.error as Error).message) : null;
  const canStart = s?.state === 'notSetUp' || s?.state === 'stopped' || s?.state === 'unhealthy';
  const recheck = (
    <Button variant="outline" onClick={() => void status.refetch()} loading={status.isFetching && !inProgress} icon={<RefreshCw className="size-4" />}>
      {t('local.recheck')}
    </Button>
  );

  return (
    <div className="space-y-5">
      <StepHeader title={t('local.title')} onBack={onBack} disabled={busy} />
      <p className="text-sm text-muted">{t('local.body')}</p>
      <div className="divide-y divide-border rounded-xl border border-border bg-surface-2 px-4" data-testid="local-server-state">
        <StateRow label={t('local.docker')} chip={docker} />
        {server && <StateRow label={t('local.server')} chip={server} />}
      </div>
      {hint && <p className="text-sm">{hint}</p>}
      {detail && <p className="text-xs break-words text-muted">{detail}</p>}
      {inProgress && (
        <p aria-live="polite" className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4 text-accent" /> {t('local.progress')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm break-words text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {s?.state === 'dockerMissing' && (
          <Button variant="primary" onClick={() => void platform.openExternal(DOCKER_INSTALL_URL)} icon={<ExternalLink className="size-4" />}>
            {t('local.installDocker')}
          </Button>
        )}
        {s?.state === 'composeMissing' && (
          <Button variant="primary" onClick={() => void platform.openExternal(COMPOSE_INSTALL_URL)} icon={<ExternalLink className="size-4" />}>
            {t('local.installCompose')}
          </Button>
        )}
        {(status.isError || (s && DOCKER_PROBLEMS.has(s.state))) && recheck}
        {s?.state === 'running' ? (
          <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={() => void connect(s.url)}>
            {t('local.continue')}
          </Button>
        ) : (
          (canStart || inProgress) && (
            <Button variant="primary" size="lg" className="w-full" loading={inProgress} onClick={() => void start()} icon={<Play className="size-4" />}>
              {t('local.start')}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
