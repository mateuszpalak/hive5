import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FolderInput } from 'lucide-react';
import { platform, type RepoCloneSignal } from '@/shell';
import { Badge, Button, Spinner, toast } from '@/ui';
import { cloneMessages } from './clone.messages';
import { CLONE_ERROR_KEYS, CLONE_CAPABILITY, joinFolder, type CloneState, type CloneTarget } from './repo-clone';

const { t } = cloneMessages;

export function canClone(info: { capabilities?: readonly string[] | undefined } | null | undefined): boolean {
  return platform.core.available && (info?.capabilities ?? []).includes(CLONE_CAPABILITY);
}

type Save = (repoId: string, path: string) => Promise<void>;

export function nextCloneState(current: CloneState | undefined, signal: RepoCloneSignal): CloneState | null | undefined {
  if (!current || current.status !== 'running') return undefined;
  const { data } = signal;
  if (current.cloneId && current.cloneId !== data.cloneId) return undefined;
  if (signal.kind === 'progress') return { ...current, cloneId: data.cloneId, phase: signal.data.phase, percent: signal.data.percent };
  if (signal.data.ok && signal.data.path) return { status: 'saving', dir: signal.data.path };
  if (signal.data.code === 'cancelled') return null;
  return { status: 'failed', code: signal.data.code ?? 'failed', message: signal.data.message ?? null, dir: current.dir };
}

export function useRepoClones(save: Save) {
  const [states, setStates] = useState<Record<string, CloneState>>({});
  const statesRef = useRef(states);
  statesRef.current = states;
  const saveRef = useRef(save);
  saveRef.current = save;

  const put = useCallback((repoId: string, state: CloneState | null) => {
    setStates(({ [repoId]: _old, ...rest }) => (state ? { ...rest, [repoId]: state } : rest));
  }, []);

  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    void platform.core
      .onRepoClone((signal) => {
        const repoId = signal.data.repoId;
        const next = nextCloneState(statesRef.current[repoId], signal);
        if (next === undefined) return;
        put(repoId, next);
        if (next?.status !== 'saving') return;
        saveRef
          .current(repoId, next.dir)
          .then(() => {
            put(repoId, null);
            toast.success(t('done', { path: next.dir }));
          })
          .catch((err: Error) => put(repoId, { status: 'failed', code: 'save_failed', message: err.message, dir: next.dir }));
      })
      .then((u) => (gone ? u() : (off = u)));
    return () => {
      gone = true;
      off?.();
    };
  }, [put]);

  const start = useCallback(
    (target: CloneTarget, parent: string | null) => {
      const dir = parent ? joinFolder(parent, target.slug) : target.relativeDir;
      put(target.repoId, { status: 'running', cloneId: null, dir: parent ? dir : null, phase: 'starting', percent: null });
      platform.core
        .cloneRepo({ repoId: target.repoId, url: target.url, dir, ...(target.branch ? { branch: target.branch } : {}) })
        .then((started) => {
          const cur = statesRef.current[target.repoId];
          if (cur?.status === 'running') put(target.repoId, { ...cur, cloneId: cur.cloneId ?? started.cloneId, dir: started.dir });
        })
        .catch((err: Error) => put(target.repoId, { status: 'failed', code: 'start_failed', message: err.message, dir: null }));
    },
    [put],
  );

  const cancel = useCallback((repoId: string) => {
    const cur = statesRef.current[repoId];
    if (cur?.status === 'running' && cur.cloneId) void platform.core.cancelClone(cur.cloneId).catch(() => undefined);
  }, []);

  return { states, start, cancel, dismiss: (repoId: string) => put(repoId, null) };
}

export interface CloneControlsProps {
  target: CloneTarget;
  label: string;
  state: CloneState | undefined;
  onStart: (target: CloneTarget, parent: string | null) => void;
  onCancel: (repoId: string) => void;
  onDismiss: (repoId: string) => void;
}

export function CloneControls({ target, label, state, onStart, onCancel, onDismiss }: CloneControlsProps) {
  const pickParent = () =>
    void platform.core
      .pickFolder(t('pickParent', { label }))
      .then((dir) => dir && onStart(target, dir))
      .catch((err: Error) => toast.error(t('pickFailed'), { description: err.message }));

  if (state?.status === 'running' || state?.status === 'saving') {
    const phase = state.status === 'saving' ? t('saving') : t(`phase.${state.phase}`);
    const text = state.status === 'running' && state.percent !== null ? t('progress', { phase, percent: state.percent }) : phase;
    return (
      <div className="flex w-full flex-wrap items-center gap-2 text-xs text-muted" role="status" data-testid="clone-progress">
        <Spinner className="size-3.5" />
        <span className="min-w-0">{text}</span>
        {state.status === 'running' && state.dir && <span className="min-w-0 truncate font-mono">{t('into', { dir: state.dir })}</span>}
        {state.status === 'running' && (
          <Button size="sm" variant="ghost" disabled={!state.cloneId} onClick={() => onCancel(target.repoId)}>
            {t('cancel')}
          </Button>
        )}
      </div>
    );
  }

  if (state?.status === 'failed') {
    return (
      <div className="w-full space-y-1 text-xs" role="alert" data-testid="clone-failed">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="danger">{t('failed')}</Badge>
          <span className="min-w-0 text-fg">{t(CLONE_ERROR_KEYS[state.code])}</span>
        </div>
        {state.code === 'save_failed' && state.dir && <p className="break-all font-mono text-muted">{state.dir}</p>}
        {state.message && <p className="break-words font-mono text-muted">{t('details', { message: state.message })}</p>}
        <div className="flex flex-wrap gap-2">
          {state.code !== 'save_failed' && (
            <Button size="sm" variant="secondary" onClick={() => onStart(target, null)}>
              {t('retry')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => onDismiss(target.repoId)}>
            {t('dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-wrap items-center gap-2" data-testid="clone-idle">
      <Button size="sm" variant="secondary" icon={<Download className="size-4" />} title={t('hint', { dir: target.relativeDir })} onClick={() => onStart(target, null)}>
        {t('button')}
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={t('elsewhere')} title={t('elsewhere')} onClick={pickParent}>
        <FolderInput className="size-4" />
      </Button>
      <p className="w-full text-xs text-muted">{t('hint', { dir: target.relativeDir })}</p>
    </div>
  );
}
