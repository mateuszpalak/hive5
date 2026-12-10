import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, Eye, Keyboard, OctagonX, RefreshCw } from 'lucide-react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { LocalLiveAttachResponse, LocalLiveEndReason, LocalLiveMode, LocalSession } from '@hive/contracts';
import { useWsEvent } from '@/shell';
import { Badge, Button, cn, Spinner, Switch, toast } from '@/ui';
import { createXterm, decodeBase64 } from './TerminalView';
import { EarlyOutput, endText, fitFontSize, herdrLiveApi, InputQueue, keySequence, liveSizing, PHONE_QUERY, readResizeOnPhone, writeResizeOnPhone, type LiveSizing, type QuickKey } from './herdr-live';
import { herdrMessages } from './herdr.messages';

const { t: tr } = herdrMessages;

type State = { kind: 'connecting'; mode: LocalLiveMode } | { kind: 'attached'; view: LocalLiveAttachResponse } | { kind: 'ended'; text: string } | { kind: 'error'; message: string };

const KEEPALIVE_MS = 20_000;

const QUICK_KEYS: { key: QuickKey; label: string; icon?: React.ReactNode }[] = [
  { key: 'enter', label: 'Enter', icon: <CornerDownLeft className="size-4" /> },
  { key: 'esc', label: 'Esc' },
  { key: 'ctrl-c', label: 'Ctrl-C', icon: <OctagonX className="size-4" /> },
  {
    key: 'up',
    get label() {
      return tr('key.up');
    },
    icon: <ArrowUp className="size-4" />,
  },
  {
    key: 'down',
    get label() {
      return tr('key.down');
    },
    icon: <ArrowDown className="size-4" />,
  },
  { key: 'tab', label: 'Tab' },
];

const early = new EarlyOutput();

const BASE_FONT = 13;

function usePhoneLike(): boolean {
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_QUERY) : null;
  const [phone, setPhone] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const on = () => setPhone(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return phone;
}

const MIN_FONT = 6;

function fitToWidth(t: Terminal, el: HTMLElement, cols: number, rows: number): void {
  el.style.transform = '';
  t.options.fontSize = fitFontSize(el.clientWidth, cols, BASE_FONT, MIN_FONT);
  t.resize(cols, rows);
  const screen = el.querySelector<HTMLElement>('.xterm-screen')?.offsetWidth ?? 0;
  if (screen > el.clientWidth && el.clientWidth > 0) {
    el.style.transformOrigin = '0 0';
    el.style.transform = `scale(${el.clientWidth / screen})`;
  }
}

function unfit(t: Terminal, el: HTMLElement): void {
  el.style.transform = '';
  t.options.fontSize = BASE_FONT;
}

export interface LiveTexts {
  connecting: string;
  hintControl: (agent: string) => string;
  size: string;
  end: Partial<Record<LocalLiveEndReason, string>>;
}

export function HerdrLiveView({ deviceId, session, texts }: { deviceId: string; session: Pick<LocalSession, 'id' | 'agent'>; texts?: LiveTexts }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const view = useRef<LocalLiveAttachResponse | null>(null);
  const queue = useRef<InputQueue | null>(null);
  const [state, setState] = useState<State>({ kind: 'connecting', mode: 'observe' });
  const phone = usePhoneLike();
  const [resizeOnPhone, setResizeOnPhone] = useState(readResizeOnPhone);
  const sizing = useRef<LiveSizing>(liveSizing(phone, resizeOnPhone));
  sizing.current = liveSizing(phone, resizeOnPhone);

  const close = useCallback(async () => {
    const v = view.current;
    view.current = null;
    queue.current?.clear();
    if (v) await herdrLiveApi.close(deviceId, v.attachId).catch(() => {});
  }, [deviceId]);

  const applySize = useCallback((v: LocalLiveAttachResponse) => {
    const t = term.current;
    const el = host.current;
    if (!t || !el) return;
    if (v.mode === 'control' && v.resizable) {
      unfit(t, el);
      fit.current?.fit();
    } else if (v.cols && v.rows) {
      if (sizing.current.fitWidth) fitToWidth(t, el, v.cols, v.rows);
      else {
        unfit(t, el);
        t.resize(v.cols, v.rows);
      }
    } else {
      unfit(t, el);
      fit.current?.fit();
    }
  }, []);

  const attempt = useRef(0);

  const attach = useCallback(
    async (mode: LocalLiveMode) => {
      const t = term.current;
      if (!t) return;
      const mine = ++attempt.current;
      setState({ kind: 'connecting', mode });
      await close();
      if (mine !== attempt.current || term.current !== t) return;
      const keepSize = mode === 'control' && sizing.current.keepSize;
      if (mode === 'control' && !keepSize && host.current) unfit(t, host.current);
      fit.current?.fit();
      try {
        const v = await herdrLiveApi.open(deviceId, { sessionId: session.id, mode, cols: t.cols, rows: t.rows, ...(keepSize ? { keepSize: true } : {}) });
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
    if (!(v.mode === 'control' && v.resizable)) applySize(view.current);
  });
  useWsEvent('runner.local_live.detached', (p) => {
    if (p.attachId !== view.current?.attachId) return;
    view.current = null;
    if (term.current) term.current.options.disableStdin = true;
    setState({ kind: 'ended', text: texts?.end[p.reason] ?? endText(p.reason) });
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
      (err) => toast.error(tr('sendFailed'), { description: err.message }),
    );
    const input = t.onData((data) => {
      if (view.current?.mode === 'control') queue.current?.push(data);
    });
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      const v = view.current;
      if (!v) return;
      if (!(v.mode === 'control' && v.resizable)) {
        if (sizing.current.fitWidth && v.cols && v.rows) fitToWidth(t, el, v.cols, v.rows);
        return;
      }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, session.id]);

  const sendKey = (key: QuickKey) => {
    const t = term.current;
    if (!t || view.current?.mode !== 'control') return;
    queue.current?.push(keySequence(key, t.modes.applicationCursorKeysMode));
    t.focus();
  };

  const toggleResizeOnPhone = (on: boolean) => {
    writeResizeOnPhone(on);
    setResizeOnPhone(on);
    sizing.current = liveSizing(phone, on);
    if (view.current?.mode === 'control') void attach('control');
    else if (view.current) applySize(view.current);
  };

  const attached = state.kind === 'attached' ? state.view : null;
  const control = attached?.mode === 'control';
  const fixedSize = attached && !(attached.mode === 'control' && attached.resizable);
  return (
    <div className="flex h-full min-h-80 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {state.kind === 'connecting' && (
          <span className="flex items-center gap-2 text-muted">
            <Spinner className="size-4" /> {state.mode === 'control' ? tr('takingControl') : (texts?.connecting ?? tr('connectingHerdr'))}
          </span>
        )}
        {attached && (control ? <Badge tone="accent">{tr('inControl')}</Badge> : <Badge tone="neutral">{tr('viewOnly')}</Badge>)}
        {state.kind === 'ended' && <span className="text-muted">{state.text}</span>}
        {state.kind === 'error' && (
          <Badge tone="warning" className="max-w-full whitespace-normal">
            {state.message}
          </Badge>
        )}
        <span className="ml-auto flex flex-wrap gap-1">
          {control && (
            <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => void attach('observe')}>
              {tr('viewOnly')}
            </Button>
          )}
          {attached && !control && (
            <Button size="sm" variant="primary" icon={<Keyboard className="size-4" />} onClick={() => void attach('control')}>
              {tr('takeControl')}
            </Button>
          )}
          {(state.kind === 'ended' || state.kind === 'error') && (
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => void attach('observe')}>
              {tr('reconnect')}
            </Button>
          )}
        </span>
      </div>
      <p className="text-xs text-muted" data-testid="herdr-live-hint">
        {control ? (texts ? texts.hintControl(session.agent ?? tr('hint.agent')) : tr('hint.control', { agent: session.agent ?? tr('hint.agent') })) : tr('hint.observe')}
        {fixedSize && attached?.flavor === 'legacy'
          ? (texts?.size ?? tr('hint.legacySize'))
          : fixedSize && sizing.current.fitWidth
            ? tr('hint.fitWidth')
            : fixedSize
              ? tr('hint.herdrSize')
              : control
                ? tr('hint.resized')
                : ''}
      </p>
      {phone && !texts && (
        <label className="flex min-h-control-md items-center gap-3 text-sm">
          <Switch checked={resizeOnPhone} onChange={toggleResizeOnPhone} label={tr('fitTerminal')} />
          <span>{tr('fitTerminal')}</span>
          <span className="text-xs text-muted">{resizeOnPhone ? tr('fit.on') : tr('fit.off')}</span>
        </label>
      )}
      <div className={cn('min-h-0 flex-1 rounded-lg bg-black p-1', sizing.current.fitWidth ? 'overflow-x-hidden overflow-y-auto' : 'overflow-auto')} data-testid="herdr-terminal-box">
        <div ref={host} className="h-full min-h-72" data-testid="herdr-terminal" />
      </div>
      {control && (
        <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label={tr('agentKeys')}>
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
