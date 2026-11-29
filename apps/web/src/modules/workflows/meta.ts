import {
  Bot,
  Circle,
  CircleCheck,
  CircleCheckBig,
  CircleMinus,
  CirclePlay,
  CircleX,
  ClipboardCheck,
  GitBranch,
  Hand,
  LoaderCircle,
  SearchCheck,
  ShieldCheck,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import './workflows.css';
import type { WorkflowNodeKind, WorkflowRunStatus, WorkflowStepStatus } from '@hive/contracts';
import type { BadgeTone } from '@/ui';

export interface NodeKindMeta {
  label: string;
  description: string;
  icon: LucideIcon;
  /** Tailwind classes for the icon chip */
  chip: string;
}

export const NODE_KIND_META: Record<WorkflowNodeKind, NodeKindMeta> = {
  start: { label: 'Start', description: 'Początek przebiegu', icon: CirclePlay, chip: 'bg-success-soft text-success' },
  end: { label: 'Koniec', description: 'Zakończenie przebiegu', icon: CircleCheck, chip: 'bg-surface-3 text-muted' },
  agent: { label: 'Agent', description: 'Agent AI wykonuje instrukcję', icon: Bot, chip: 'bg-info-soft text-info' },
  approval: { label: 'Bramka akceptacji', description: 'Człowiek zatwierdza lub odrzuca', icon: ShieldCheck, chip: 'bg-accent-soft text-warning' },
  condition: { label: 'Warunek', description: 'Rozgałęzienie wg wyrażenia', icon: GitBranch, chip: 'bg-surface-3 text-fg' },
  action: { label: 'Akcja', description: 'Akcja integracji (GitHub, Linear…)', icon: Zap, chip: 'bg-danger-soft text-danger' },
  human_task: { label: 'Zadanie dla człowieka', description: 'Tworzy zadanie na tablicy', icon: ClipboardCheck, chip: 'bg-success-soft text-success' },
};

/** Order in the editor palette. */
export const PALETTE: WorkflowNodeKind[] = ['agent', 'approval', 'condition', 'action', 'human_task', 'end', 'start'];

/**
 * Step states in the live diagram. Each has its own icon (shape) as well as a colour, so states
 * stay apart without colour vision: „Czeka na człowieka” is an amber hand, „Do przeglądu” a violet
 * magnifier on a dashed border.
 */
export const STEP_STATUS_META: Record<WorkflowStepStatus, { label: string; tone: BadgeTone; ring: string; dot: string; icon: LucideIcon; text: string }> = {
  pending: { label: 'Oczekuje', tone: 'neutral', ring: 'border-border', dot: 'bg-status-idle', icon: Circle, text: 'text-subtle' },
  running: { label: 'W toku', tone: 'info', ring: 'border-status-working ring-4 ring-status-working/20', dot: 'bg-status-working animate-pulse', icon: LoaderCircle, text: 'text-status-working' },
  blocked: { label: 'Czeka na człowieka', tone: 'waiting', ring: 'border-status-blocked ring-4 ring-status-blocked/25', dot: 'bg-status-blocked animate-pulse', icon: Hand, text: 'text-waiting-ink' },
  needs_review: {
    label: 'Do przeglądu',
    tone: 'warning',
    ring: 'border-dashed border-(--wf-review) ring-4 ring-(--wf-review)/15',
    dot: 'bg-(--wf-review)',
    icon: SearchCheck,
    text: 'text-(--wf-review)',
  },
  succeeded: { label: 'Gotowe', tone: 'success', ring: 'border-status-done', dot: 'bg-status-done', icon: CircleCheckBig, text: 'text-success' },
  failed: { label: 'Błąd', tone: 'danger', ring: 'border-danger ring-4 ring-danger/15', dot: 'bg-danger', icon: CircleX, text: 'text-danger' },
  skipped: { label: 'Pominięty', tone: 'neutral', ring: 'border-dashed border-border opacity-60', dot: 'bg-surface-3', icon: CircleMinus, text: 'text-subtle' },
};

export const RUN_STATUS_META: Record<WorkflowRunStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Oczekuje', tone: 'neutral' },
  running: { label: 'W toku', tone: 'info' },
  blocked: { label: 'Czeka na decyzję', tone: 'waiting' },
  succeeded: { label: 'Zakończony', tone: 'success' },
  failed: { label: 'Błąd', tone: 'danger' },
  cancelled: { label: 'Anulowany', tone: 'neutral' },
};

/** Stroke colours for edges (CSS variables from styles.css so both themes work). */
export const EDGE_COLORS = {
  idle: 'var(--color-subtle)',
  taken: 'var(--color-status-done)',
  active: 'var(--color-status-working)',
  skipped: 'var(--color-border)',
  reject: 'var(--color-danger)',
} as const;

/**
 * Step logs stamp lines with the server's UTC clock (`[18:29:43] …`); show them in the viewer's
 * local time like every other date on the page. `baseIso` (the step start) gives the date, and a
 * time earlier than the previous line means the log crossed midnight.
 */
export function localizeLog(log: string, baseIso: string | null | undefined): string {
  if (!log || !baseIso) return log;
  const base = new Date(baseIso);
  if (Number.isNaN(base.getTime())) return log;
  let day = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate());
  let prev = -1;
  return log.replace(/^\[(\d{2}):(\d{2}):(\d{2})\]/gm, (_m, h: string, mi: string, se: string) => {
    const secs = Number(h) * 3600 + Number(mi) * 60 + Number(se);
    if (prev >= 0 && secs < prev) day += 86_400_000;
    prev = secs;
    const d = new Date(day + secs * 1000);
    return `[${d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}]`;
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function formatDuration(from: string | null | undefined, to: string | null | undefined): string {
  if (!from) return '—';
  const ms = (to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime();
  if (ms < 1000) return '<1 s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60_000);
  if (m < 1) return 'przed chwilą';
  if (m < 60) return `${m} min temu`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} godz. temu`;
  const d = Math.round(h / 24);
  return d === 1 ? 'wczoraj' : `${d} dni temu`;
}
