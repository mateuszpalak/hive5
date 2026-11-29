import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Keyboard, RefreshCw, ShieldAlert } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { platform, PlatformCommandError, type AttachMode, type CoreScreen } from '@/shell';
import { Badge, Button, Spinner, toast } from '@/ui';

/** Paint a daemon screen snapshot (text lines + cursor) into a fresh xterm. */
export function screenToAnsi(screen: CoreScreen): string {
  const body = screen.lines.map((l) => l.replace(/\s+$/, '')).join('\r\n');
  // ESC[H home, ESC[2J clear, then the lines and the cursor position (1-based)
  return `\x1b[H\x1b[2J${body}\x1b[${screen.cursor.row + 1};${screen.cursor.col + 1}H${screen.cursor.visible ? '\x1b[?25h' : '\x1b[?25l'}`;
}

/**
 * A fresh xterm.js terminal with Hive5's options, opened in `el` and fitted to it. Shared by
 * Hive5 Core terminals (below) and live herdr sessions (`HerdrLiveView`).
 */
export function createXterm(el: HTMLElement): { term: Terminal; fit: FitAddon } {
  const term = new Terminal({ convertEol: false, cursorBlink: true, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, scrollback: 5000, disableStdin: true });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  fit.fit();
  return { term, fit };
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type State = { kind: 'connecting' } | { kind: 'attached'; mode: AttachMode } | { kind: 'detached'; reason: string } | { kind: 'error'; message: string };

const DETACH_REASON: Record<string, string> = {
  taken_over: 'Sterowanie przejęła inna osoba lub inne okno.',
  slow: 'Połączenie nie nadążało — połącz ponownie.',
  exited: 'Sesja się zakończyła.',
  removed: 'Sesja została usunięta.',
};

/**
 * Live terminal of a local Hive5 Core session (xterm.js): observe (read only), take control
 * (type; one controller at a time) or take over by force from whoever controls it.
 */
export function TerminalView({ sessionId, initialMode = 'observe' }: { sessionId: string; initialMode?: AttachMode }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const attachment = useRef<string | null>(null);
  const mode = useRef<AttachMode>(initialMode);
  const [state, setState] = useState<State>({ kind: 'connecting' });

  const detach = useCallback(async () => {
    const id = attachment.current;
    attachment.current = null;
    if (id) await platform.core.detach(id).catch(() => {});
  }, []);

  const attach = useCallback(
    async (next: AttachMode, force = false) => {
      const t = term.current;
      if (!t) return;
      setState({ kind: 'connecting' });
      await detach();
      try {
        const res = await platform.core.attach(sessionId, next, force);
        attachment.current = res.attachmentId;
        mode.current = next;
        t.reset();
        if (res.screen) t.write(screenToAnsi(res.screen));
        t.options.disableStdin = next !== 'control';
        if (next === 'control' && fit.current) {
          fit.current.fit();
          await platform.core.terminalResize(sessionId, t.cols, t.rows).catch(() => {});
          t.focus();
        }
        setState({ kind: 'attached', mode: next });
      } catch (err) {
        const message = (err as Error).message;
        // someone else controls it: offer a forced take-over
        if (next === 'control' && !force && err instanceof PlatformCommandError && err.reason === 'not_controller') {
          setState({ kind: 'error', message: 'Terminalem steruje teraz ktoś inny. Możesz przejąć sterowanie.' });
        } else setState({ kind: 'error', message });
      }
    },
    [sessionId, detach],
  );

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const { term: t, fit: f } = createXterm(el);
    term.current = t;
    fit.current = f;
    const input = t.onData((data) => {
      if (mode.current !== 'control' || !attachment.current) return;
      void platform.core.terminalInput(sessionId, data).catch((err: Error) => toast.error('Nie wysłano znaków', { description: err.message }));
    });
    const ro = new ResizeObserver(() => {
      f.fit();
      if (mode.current === 'control' && attachment.current) void platform.core.terminalResize(sessionId, t.cols, t.rows).catch(() => {});
    });
    ro.observe(el);
    let offOutput: (() => void) | null = null;
    let offDetached: (() => void) | null = null;
    let disposed = false;
    void platform.core
      .onTerminalOutput((out) => {
        if (out.attachmentId === attachment.current) t.write(decodeBase64(out.dataBase64));
      })
      .then((off) => (disposed ? off() : (offOutput = off)));
    void platform.core
      .onDetached((d) => {
        if (d.attachmentId !== attachment.current) return;
        attachment.current = null;
        setState({ kind: 'detached', reason: DETACH_REASON[d.reason] ?? `Odłączono (${d.reason}).` });
      })
      .then((off) => (disposed ? off() : (offDetached = off)));
    void attach(initialMode);
    return () => {
      disposed = true;
      input.dispose();
      ro.disconnect();
      offOutput?.();
      offDetached?.();
      void detach();
      t.dispose();
      term.current = null;
    };
    // the terminal is created once per session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  return (
    <div className="flex h-full min-h-80 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {state.kind === 'connecting' && (
          <span className="flex items-center gap-2 text-muted">
            <Spinner className="size-4" /> Łączę z terminalem…
          </span>
        )}
        {state.kind === 'attached' && (state.mode === 'control' ? <Badge tone="accent">Sterujesz</Badge> : <Badge tone="neutral">Podgląd</Badge>)}
        {state.kind === 'detached' && <span className="text-muted">{state.reason}</span>}
        {state.kind === 'error' && <span className="text-warning">{state.message}</span>}
        <span className="ml-auto flex flex-wrap gap-1">
          {!(state.kind === 'attached' && state.mode === 'observe') && (
            <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => void attach('observe')}>
              Tylko podgląd
            </Button>
          )}
          {!(state.kind === 'attached' && state.mode === 'control') && (
            <Button size="sm" variant="outline" icon={<Keyboard className="size-4" />} onClick={() => void attach('control')}>
              Steruj
            </Button>
          )}
          {state.kind === 'error' && (
            <Button size="sm" variant="primary" icon={<ShieldAlert className="size-4" />} onClick={() => void attach('control', true)}>
              Przejmij sterowanie
            </Button>
          )}
          {state.kind === 'detached' && (
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => void attach(mode.current)}>
              Połącz ponownie
            </Button>
          )}
        </span>
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-hidden rounded-lg bg-black p-1" data-testid="terminal" />
    </div>
  );
}
