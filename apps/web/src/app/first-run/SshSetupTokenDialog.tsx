import { useEffect, useReducer, useState } from 'react';
import { commandErrorMessage, platform, setupTokenDirSchema, vpsErrorCode, vpsHostSchema } from '@/platform';
import { Badge, Button, Dialog, Disclosure, Field, Input, Spinner } from '@/ui';
import { firstRunMessages } from './messages';
import { sshHostFromServerUrl, sshTokenBusy, sshTokenReducer, type SshProblem } from './ssh-setup-token';

const { t } = firstRunMessages;

function toProblem(err: unknown): SshProblem {
  return { code: vpsErrorCode(err) ?? null, message: err instanceof Error ? err.message : String(err) };
}

function problemText(p: SshProblem): string {
  if (p.code === 'hostKeyMismatch' && !p.message) return t('ssh.keyChangedAfterTrust');
  if (p.code === 'sudoPasswordRequired') return t('ssh.sudoPassword');
  // a login check reports a code and ssh's detail; a rejected call already has a translated message
  return p.raw && p.code ? commandErrorMessage({ kind: 'Vps', code: p.code, message: p.message }) : p.message;
}

/**
 * PLQ-585 (part of PLQ-581, D64): "Read the setup token over SSH" for the first-admin form after
 * "Connect to a server" (desktop only). The person confirms the host key fingerprint (as in "Add
 * server (VPS)"), the app logs in with an SSH key and runs the fixed `server.sh
 * --print-setup-token`; the token goes to `onToken` and from there straight into the form. It is
 * never rendered, copied or logged here.
 */
export function SshSetupTokenDialog({ onToken, onAlreadySetUp, onClose }: { onToken: (token: string, host: string) => void; onAlreadySetUp: () => void; onClose: () => void }) {
  const { t, rich } = firstRunMessages.useT();
  const [state, dispatch] = useReducer(sshTokenReducer, { kind: 'form' });
  const [host, setHost] = useState(() => sshHostFromServerUrl(platform.serverUrl()));
  const [dir, setDir] = useState('');
  const [touched, setTouched] = useState(false);
  const [dirOpen, setDirOpen] = useState(false);

  const hostOk = vpsHostSchema.safeParse(host.trim()).success;
  const dirOk = dir.trim() === '' || setupTokenDirSchema.safeParse(dir.trim()).success;

  useEffect(() => {
    if (state.kind !== 'probing') return;
    let live = true;
    platform.vps.probe(state.host).then(
      (probe) => live && dispatch({ type: 'probed', probe }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state]);

  useEffect(() => {
    if (state.kind !== 'trusting') return;
    let live = true;
    platform.vps.trustHost(state.host, state.fingerprint).then(
      () => live && dispatch({ type: 'trusted' }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state]);

  useEffect(() => {
    if (state.kind !== 'reading') return;
    let live = true;
    const { host: target, dir: installDir } = state;
    platform.vps.readSetupToken(target, installDir || null).then(
      (token) => {
        if (live) onToken(token, target);
      },
      (err: unknown) => {
        if (!live) return;
        const problem = toProblem(err);
        if (problem.code === 'alreadySetUp') {
          onAlreadySetUp();
          return;
        }
        if (problem.code === 'severalServers') setDirOpen(true);
        dispatch({ type: 'failed', problem });
      },
    );
    return () => {
      live = false;
    };
    // the callbacks are read once, when reading starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const connect = () => {
    setTouched(true);
    if (!hostOk || !dirOk) return;
    dispatch({ type: 'connect', host: host.trim(), dir: dir.trim() });
  };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (state.kind === 'form') {
    body = (
      <form
        id="ssh-setup-token-form"
        className="space-y-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          connect();
        }}
      >
        <p className="text-muted">{rich('ssh.intro', { command: <code className="font-mono text-xs">server.sh --print-setup-token</code> })}</p>
        <Field label={t('ssh.host')} help={t('ssh.hostHelp')} error={touched && !hostOk ? t('ssh.hostInvalid') : undefined}>
          {(p) => (
            <Input
              {...p}
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="admin@hive.example.com"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              className="font-mono"
              data-autofocus
            />
          )}
        </Field>
        <Disclosure key={dirOpen ? 'open' : 'closed'} title={t('ssh.advanced')} defaultOpen={dirOpen}>
          <Field label={t('ssh.dir')} help={t('ssh.dirHelp')} error={touched && !dirOk ? t('ssh.dirInvalid') : undefined}>
            {(p) => <Input {...p} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="/opt/hive5" autoComplete="off" spellCheck={false} autoCapitalize="off" className="font-mono" />}
          </Field>
        </Disclosure>
        <p className="text-xs text-muted">{t('ssh.requirements')}</p>
      </form>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button type="submit" form="ssh-setup-token-form" variant="primary" disabled={touched && (!hostOk || !dirOk)}>
          {t('ssh.connect')}
        </Button>
      </>
    );
  } else if (state.kind === 'confirmKey') {
    body = (
      <div className="space-y-3 text-sm">
        <p className="font-medium">{t('ssh.keyTitle')}</p>
        <p className="text-muted">{rich('ssh.keyBody', { command: <code className="font-mono text-xs">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> })}</p>
        {state.probe.keyChanged && (
          <div className="space-y-1" role="alert">
            <Badge tone="danger">{t('ssh.keyChanged')}</Badge>
            <p className="text-xs text-muted">{t('ssh.keyChangedBody')}</p>
          </div>
        )}
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {state.probe.keys.map((k) => (
            <li key={k.fingerprint} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-xs text-muted">{k.keyType}</span>
                <code className="block font-mono text-xs break-all">{k.fingerprint}</code>
              </span>
              <Button size="sm" variant="outline" onClick={() => dispatch({ type: 'confirmKey', fingerprint: k.fingerprint })}>
                {t('ssh.trust')}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    );
    footer = (
      <Button variant="ghost" onClick={() => dispatch({ type: 'back' })}>
        {t('back')}
      </Button>
    );
  } else if (state.kind === 'problem') {
    body = (
      <div className="space-y-3 text-sm" role="alert">
        <Badge tone="danger">{t('ssh.problem')}</Badge>
        <p className="break-words">{problemText(state.problem)}</p>
        <p className="text-muted">{t('ssh.fallback')}</p>
      </div>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('ssh.pasteInstead')}
        </Button>
        <Button variant="outline" onClick={() => dispatch({ type: 'back' })}>
          {t('back')}
        </Button>
        <Button variant="primary" onClick={() => dispatch({ type: 'connect', host: state.host, dir: state.dir })}>
          {t('ssh.retry')}
        </Button>
      </>
    );
  } else {
    const text =
      state.kind === 'probing'
        ? state.afterTrust
          ? t('ssh.loggingIn', { host: state.host })
          : t('ssh.scanning', { host: state.host })
        : state.kind === 'trusting'
          ? t('ssh.trusting')
          : t('ssh.reading', { host: state.host });
    body = (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <Spinner className="size-4" />
        {text}
      </p>
    );
    footer = (
      <Button variant="ghost" onClick={onClose}>
        {t('cancel')}
      </Button>
    );
  }

  return (
    <Dialog open onClose={onClose} persistent={sshTokenBusy(state)} size="md" title={t('ssh.title')} footer={footer}>
      {body}
    </Dialog>
  );
}
