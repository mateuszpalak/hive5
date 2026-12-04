import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from '@tanstack/react-router';
import { Check, ExternalLink } from 'lucide-react';
import { useWsEvent, useWsTopic } from '@/shell';
import { Button, Markdown, Spinner, StatusText, agentStatus, usePresence } from '@/ui';
import { useAgentRuns, useMarkSeen } from './api';
import { RunStatusBadge } from './components';
import { relativeTime, runTitle } from './format';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

const OPEN_DELAY_MS = 450;
const CLOSE_DELAY_MS = 180;
const LONG_PRESS_MS = 500;
const MAX_CHARS = 900;

/** Last `max` characters, on a word boundary, for the preview. */
export function tail(text: string, max = MAX_CHARS): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(t.length - max);
  const space = cut.indexOf(' ');
  return `…${space > 0 && space < 40 ? cut.slice(space + 1) : cut}`;
}

/**
 * herdr-style "peek": hover (desktop) or long-press (touch) an agent in the sidebar to see what it
 * is doing right now (the streamed text of the current run or the result of the last one) and
 * mark it as seen without opening it.
 */
export function AgentPeek({ agent, children }: { agent: AgentDetails; children: ReactNode }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const longPressed = useRef(false);

  const clear = () => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    openTimer.current = closeTimer.current = null;
  };
  const show = () => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const narrow = window.innerWidth < 640;
    setPos(narrow ? { top: Math.min(r.bottom + 6, window.innerHeight - 320), left: 12 } : { top: Math.min(r.top, window.innerHeight - 340), left: r.right + 8 });
    setOpen(true);
  };
  const scheduleOpen = (delay: number) => {
    clear();
    openTimer.current = window.setTimeout(show, delay);
  };
  const scheduleClose = () => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  useEffect(() => clear, []);
  const presence = usePresence<HTMLDivElement>(open);

  return (
    <div
      ref={anchor}
      onMouseEnter={() => scheduleOpen(OPEN_DELAY_MS)}
      onMouseLeave={scheduleClose}
      onTouchStart={() => {
        longPressed.current = false;
        clear();
        openTimer.current = window.setTimeout(() => {
          longPressed.current = true;
          show();
        }, LONG_PRESS_MS);
      }}
      onTouchEnd={() => {
        if (openTimer.current) window.clearTimeout(openTimer.current);
      }}
      onTouchMove={() => {
        if (openTimer.current) window.clearTimeout(openTimer.current);
      }}
      onClickCapture={(e) => {
        // a long press opens the peek instead of navigating
        if (longPressed.current) {
          e.preventDefault();
          e.stopPropagation();
          longPressed.current = false;
        }
      }}
      onContextMenu={(e) => {
        if (longPressed.current) e.preventDefault();
      }}
    >
      {children}
      {presence.mounted &&
        pos &&
        createPortal(
          <div
            ref={presence.ref}
            role="dialog"
            data-state={presence.state}
            inert={!open}
            aria-label={t('peek.label', { name: agent.name })}
            className="fixed z-50 w-[min(22rem,calc(100vw-24px))] motion-pop rounded-xl border border-border bg-surface p-3 text-fg shadow-pop"
            style={{ top: pos.top, left: pos.left }}
            onMouseEnter={clear}
            onMouseLeave={scheduleClose}
          >
            <PeekBody agent={agent} onClose={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function PeekBody({ agent, onClose }: { agent: AgentDetails; onClose: () => void }) {
  const navigate = useNavigate();
  const runs = useAgentRuns(agent.id);
  const seen = useMarkSeen();
  const latest = runs.data?.[0] ?? null;
  const live = latest && !latest.finishedAt ? latest.id : null;
  const [streamed, setStreamed] = useState('');
  useEffect(() => setStreamed(''), [live]);
  // PLQ-607: the live stream of a run is for its participants only
  useWsTopic(live && !latest?.privateView ? `agent.run:${live}` : null);
  useWsEvent(
    'agent.run.event',
    (p) => {
      if (p.runId !== live) return;
      const ev = p.event;
      if (ev.type === 'text_delta') setStreamed((s) => (s + ev.text).slice(-4000));
      else if (ev.type === 'message') setStreamed(ev.text.slice(-4000));
    },
    Boolean(live),
  );
  const text = useMemo(() => {
    if (!latest) return '';
    if (live) return streamed || '';
    return latest.result ?? latest.error ?? '';
  }, [latest, live, streamed]);

  const line = agentStatus(agent);
  if (runs.isLoading) return <Spinner />;
  if (!latest) return <p className="text-sm text-muted">{t('peek.neverRan', { name: agent.name })}</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{agent.name}</p>
        <RunStatusBadge status={latest.status} />
      </div>
      {line && (
        <p className="flex text-sm">
          <StatusText status={line} until />
        </p>
      )}
      <p className="line-clamp-2 text-xs text-muted">
        {relativeTime(latest.startedAt)} · {runTitle(latest, 300)}
      </p>
      <div className="max-h-56 overflow-y-auto rounded-lg bg-surface-2 px-3 py-2 text-sm">
        {text ? <Markdown>{tail(text)}</Markdown> : <p className="text-muted">{live ? t('peek.working') : t('peek.noResult')}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {agent.status === 'done' && (
          <Button size="sm" variant="ghost" icon={<Check className="size-3.5" />} loading={seen.isPending} onClick={() => seen.mutate(agent.id, { onSuccess: onClose })}>
            {t('peek.markSeen')}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          icon={<ExternalLink className="size-3.5" />}
          onClick={() => {
            onClose();
            void navigate({ to: '/agents/runs/$runId', params: { runId: latest.id } });
          }}
        >
          {t('open')}
        </Button>
      </div>
    </div>
  );
}
