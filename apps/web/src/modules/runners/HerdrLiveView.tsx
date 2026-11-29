import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, Eye, Keyboard, OctagonX, RefreshCw } from 'lucide-react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { LocalLiveAttachResponse, LocalLiveMode, LocalSession } from '@hive/contracts';
import { useWsEvent } from '@/shell';
import { Badge, Button, Spinner, toast } from '@/ui';
import { createXterm, decodeBase64 } from './TerminalView';
import { EarlyOutput, endText, herdrLiveApi, InputQueue, keySequence, type QuickKey } from './herdr-live';

type State = { kind: 'connecting'; mode: LocalLiveMode } | { kind: 'attached'; view: LocalLiveAttachResponse } | { kind: 'ended'; text: string } | { kind: 'error'; message: string };

const KEEPALIVE_MS = 20_000;

const QUICK_KEYS: { key: QuickKey; label: string; icon?: React.ReactNode }[] = [
  { key: 'enter', label: 'Enter', icon: <CornerDownLeft className="size-4" /> },
  { key: 'esc', label: 'Esc' },
  { key: 'ctrl-c', label: 'Ctrl-C', icon: <OctagonX className="size-4" /> },
  { key: 'up', label: 'Strzałka w górę', icon: <ArrowUp className="size-4" /> },
  { key: 'down', label: 'Strzałka w dół', icon: <ArrowDown className="size-4" /> },
  { key: 'tab', label: 'Tab' },
];

/** shared across views: output that came before its attach request answered */
const early = new EarlyOutput();

/**
 * Live terminal of a herdr session (PLQ-470), through the owner's server and the device: herdr
 * core streams the pane, the herdr TUI is polled. Starts as „Tylko podgląd”; „Przejmij sterowanie”
 * sends what the person types (and the quick keys) to the agent's own TUI — Hive5 never answers
 * for them.
 */
export function HerdrLiveView({ deviceId, session }: { deviceId: string; session: Pick<LocalSession, 'id' | 'agent'> }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const view = useRef<LocalLiveAttachResponse | null>(null);
  const queue = useRef<InputQueue | null>(null);
  const [state, setState] = useState<State>({ kind: 'connecting', mode: 'observe' });

  const close = useCallback(async () => {
    const v = view.current;
    view.current = null;
    queue.current?.clear();
    if (v) await herdrLiveApi.close(deviceId, v.attachId).catch(() => {});
  }, [deviceId]);

  /** the pane keeps herdr's size: the terminal shows exactly that many cells */
  const applySize = useCallback((v: LocalLiveAttachResponse) => {
    const t = term.current;
    if (!t) return;
    if (v.mode === 'control' && v.resizable) fit.current?.fit();
    else if (v.cols && v.rows) t.resize(v.cols, v.rows);
    else fit.current?.fit();
  }, []);

  /** bumped by every attach and unmount: an answer for an older attempt is closed, not shown */
  const attempt = useRef(0);

  const attach = useCallback(
    async (mode: LocalLiveMode) => {
      const t = term.current;
      if (!t) return;
      const mine = ++attempt.current;
      setState({ kind: 'connecting', mode });
      await close();
      if (mine !== attempt.current || term.current !== t) return;
      fit.current?.fit();
      try {
        const v = await herdrLiveApi.open(deviceId, { sessionId: session.id, mode, cols: t.cols, rows: t.rows });
        if (mine !== attempt.current || term.current !== t) {
          void herdrLiveApi.close(deviceId, v.attachId).catch(() => {});
          return;
        }
        view.current = v;
        t.reset();
        applySize(v);
        for (const chunk of early.take(v.attachId)) t.write(decodeBase64(chunk));
        t.options.disableStdin = mode !== 'control';
        if (mode === 'control') t.focus();
        setState({ kind: 'attached', view: v });
      } catch (err) {
        if (mine === attempt.current) setState({ kind: 'error', message: (err as Error).message });
      }
    },
    [deviceId, session.id, close, applySize],
  );

  useWsEvent('runner.local_live.output', (p) => {
    if (p.attachId === view.current?.attachId) term.current?.write(decodeBase64(p.dataBase64));
    else if (!view.current) early.keep(p.attachId, p.dataBase64);
  });
  useWsEvent('runner.local_live.resized', (p) => {
    const v = view.current;
    if (p.attachId !== v?.attachId) return;
    view.current = { ...v, cols: p.cols, rows: p.rows };
    if (!(v.mode === 'control' && v.resizable)) term.current?.resize(p.cols, p.rows);
  });
  useWsEvent('runner.local_live.detached', (p) => {
    if (p.attachId !== view.current?.attachId) return;
    view.current = null;
    if (term.current) term.current.options.disableStdin = true;
    setState({ kind: 'ended', text: endText(p.reason) });
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const { term: t, fit: f } = createXterm(el);
    term.current = t;
    fit.current = f;
    queue.current = new InputQueue(
      async (data) => {
        const v = view.current;
        if (v?.mode === 'control') await herdrLiveApi.input(deviceId, v.attachId, data);
      },
      (err) => toast.error('Nie wysłano znaków', { description: err.message }),
    );
    const input = t.onData((data) => {
      if (view.current?.mode === 'control') queue.current?.push(data);
    });
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const v = view.current;
      if (!v || !(v.mode === 'control' && v.resizable)) return;
      f.fit();
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const cur = view.current;
        if (cur) void herdrLiveApi.resize(deviceId, cur.attachId, t.cols, t.rows).catch(() => {});
      }, 200);
    });
    ro.observe(el);
    const keepalive = setInterval(() => {
      const v = view.current;
      if (v) void herdrLiveApi.keepalive(deviceId, v.attachId).catch(() => {});
    }, KEEPALIVE_MS);
    // closing the tab ends the view at once (otherwise its lease runs out after a minute)
    const onHide = () => {
      const v = view.current;
      if (v) void herdrLiveApi.close(deviceId, v.attachId, true).catch(() => {});
    };
    window.addEventListener('pagehide', onHide);
    void attach('observe');
    return () => {
      window.removeEventListener('pagehide', onHide);
      input.dispose();
      ro.disconnect();
      clearInterval(keepalive);
      if (resizeTimer) clearTimeout(resizeTimer);
      attempt.current += 1;
      void close();
      t.dispose();
      term.current = null;
    };
    // one terminal per session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, session.id]);

  const sendKey = (key: QuickKey) => {
    const t = term.current;
    if (!t || view.current?.mode !== 'control') return;
    queue.current?.push(keySequence(key, t.modes.applicationCursorKeysMode));
    t.focus();
  };

  const attached = state.kind === 'attached' ? state.view : null;
  const control = attached?.mode === 'control';
  const fixedSize = attached && !(attached.mode === 'control' && attached.resizable);
  return (
    <div className="flex h-full min-h-80 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {state.kind === 'connecting' && (
          <span className="flex items-center gap-2 text-muted">
            <Spinner className="size-4" /> {state.mode === 'control' ? 'Przejmuję sterowanie…' : 'Łączę z sesją w herdr…'}
          </span>
        )}
        {attached && (control ? <Badge tone="accent">Sterujesz</Badge> : <Badge tone="neutral">Tylko podgląd</Badge>)}
        {state.kind === 'ended' && <span className="text-muted">{state.text}</span>}
        {state.kind === 'error' && (
          <Badge tone="warning" className="max-w-full whitespace-normal">
            {state.message}
          </Badge>
        )}
        <span className="ml-auto flex flex-wrap gap-1">
          {control && (
            <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => void attach('observe')}>
              Tylko podgląd
            </Button>
          )}
          {attached && !control && (
            <Button size="sm" variant="primary" icon={<Keyboard className="size-4" />} onClick={() => void attach('control')}>
              Przejmij sterowanie
            </Button>
          )}
          {(state.kind === 'ended' || state.kind === 'error') && (
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => void attach('observe')}>
              Połącz ponownie
            </Button>
          )}
        </span>
      </div>
      <p className="text-xs text-muted" data-testid="herdr-live-hint">
        {control
          ? `Piszesz do ${session.agent ?? 'agenta'} w herdr — Enter wysyła. Hive5 niczego nie zatwierdza za Ciebie.`
          : 'Przejmij sterowanie, żeby odpowiedzieć agentowi na pytanie albo prośbę o zgodę.'}
        {fixedSize && attached?.flavor === 'legacy' ? ' Rozmiar ustala herdr (widok odświeża się co ¼ s).' : fixedSize ? ' Rozmiar ustala okno herdr.' : ''}
      </p>
      <div className="min-h-0 flex-1 overflow-auto rounded-lg bg-black p-1">
        <div ref={host} className="h-full min-h-72" data-testid="herdr-terminal" />
      </div>
      {control && (
        <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label="Klawisze dla agenta">
          {QUICK_KEYS.map((k) => (
            <Button key={k.key} size="md" variant="outline" icon={k.icon} aria-label={k.label} onClick={() => sendKey(k.key)}>
              {k.icon ? (k.key === 'enter' || k.key === 'ctrl-c' ? k.label : null) : k.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
