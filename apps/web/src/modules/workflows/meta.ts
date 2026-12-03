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
  Laptop,
  LoaderCircle,
  TriangleAlert,
  Signpost,
  SearchCheck,
  ShieldCheck,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import './workflows.css';
import type { WorkflowNodeKind, WorkflowRunStatus, WorkflowStepStatus } from '@hive/contracts';
import { formatDateParts, formatRelative, formatTime } from '@/shell';
import type { BadgeTone } from '@/ui';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

export interface NodeKindMeta {
  label: string;
  description: string;
  icon: LucideIcon;
  /** Tailwind classes for the icon chip */
  chip: string;
}

/** `extra` with a `label` (and `description`) read in the active language. */
function labelled<T extends object>(key: `stepStatus.${WorkflowStepStatus}` | `runStatus.${WorkflowRunStatus}`, extra: T): T & { readonly label: string } {
  return Object.defineProperty({ ...extra }, 'label', { get: () => t(key), enumerable: true }) as T & { readonly label: string };
}
function kindMeta(kind: WorkflowNodeKind, icon: LucideIcon, chip: string): NodeKindMeta {
  return {
    get label() {
      return t(`kind.${kind}`);
    },
    get description() {
      return t(`kind.${kind}.description`);
    },
    icon,
    chip,
  };
}

export const NODE_KIND_META: Record<WorkflowNodeKind, NodeKindMeta> = {
  start: kindMeta('start', CirclePlay, 'bg-success-soft text-success'),
  end: kindMeta('end', CircleCheck, 'bg-surface-3 text-muted'),
  agent: kindMeta('agent', Bot, 'bg-info-soft text-info'),
  approval: kindMeta('approval', ShieldCheck, 'bg-accent-soft text-warning'),
  condition: kindMeta('condition', GitBranch, 'bg-surface-3 text-fg'),
  action: kindMeta('action', Zap, 'bg-danger-soft text-danger'),
  human_task: kindMeta('human_task', ClipboardCheck, 'bg-success-soft text-success'),
  // PLQ-561: advisory, never a gate: a neutral chip, not the gate's honey
  decision: kindMeta('decision', Signpost, 'bg-surface-3 text-fg'),
};

/** Order in the editor palette. */
export const PALETTE: WorkflowNodeKind[] = ['agent', 'approval', 'condition', 'decision', 'action', 'human_task', 'end', 'start'];

/**
 * Step states in the live diagram. Each has its own icon (shape) as well as a colour, so states
 * stay apart without colour vision: "Waiting for a person" is an amber hand, "To review" a violet
 * magnifier on a dashed border.
 */
export const STEP_STATUS_META: Record<WorkflowStepStatus, { label: string; tone: BadgeTone; ring: string; dot: string; icon: LucideIcon; text: string }> = {
  pending: labelled('stepStatus.pending', { tone: 'neutral', ring: 'border-border', dot: 'bg-status-idle', icon: Circle, text: 'text-subtle' }),
  running: labelled('stepStatus.running', {
    tone: 'info',
    ring: 'border-status-working ring-4 ring-status-working/20',
    dot: 'bg-status-working animate-pulse',
    icon: LoaderCircle,
    text: 'text-status-working',
  }),
  blocked: labelled('stepStatus.blocked', {
    tone: 'waiting',
    ring: 'border-status-blocked ring-4 ring-status-blocked/25',
    dot: 'bg-status-blocked animate-pulse',
    icon: Hand,
    text: 'text-waiting-ink',
  }),
  needs_review: labelled('stepStatus.needs_review', {
    tone: 'warning',
    ring: 'border-dashed border-(--wf-review) ring-4 ring-(--wf-review)/15',
    dot: 'bg-(--wf-review)',
    icon: SearchCheck,
    text: 'text-(--wf-review)',
  }),
  succeeded: labelled('stepStatus.succeeded', { tone: 'success', ring: 'border-status-done', dot: 'bg-status-done', icon: CircleCheckBig, text: 'text-success' }),
  failed: labelled('stepStatus.failed', { tone: 'danger', ring: 'border-danger ring-4 ring-danger/15', dot: 'bg-danger', icon: CircleX, text: 'text-danger' }),
  skipped: labelled('stepStatus.skipped', { tone: 'neutral', ring: 'border-dashed border-border opacity-60', dot: 'bg-surface-3', icon: CircleMinus, text: 'text-subtle' }),
};

/**
 * PLQ-577 (D60, a1): a `blocked` agent step that waits for, or has no, device of the author is not
 * waiting for a person, so it never shows the amber hand (D15): a laptop ("Waiting for a device",
 * `info`) or the caution mark ("No device", neutral `warning`).
 */
export type StepDeviceHold = 'waiting' | 'blocked';
export const STEP_DEVICE_HOLD_META: Record<StepDeviceHold, (typeof STEP_STATUS_META)[WorkflowStepStatus]> = {
  waiting: {
    get label() {
      return t('stepStatus.deviceWaiting');
    },
    tone: 'info',
    ring: 'border-status-working ring-4 ring-status-working/15',
    dot: 'bg-status-working',
    icon: Laptop,
    text: 'text-muted',
  },
  blocked: {
    get label() {
      return t('stepStatus.deviceBlocked');
    },
    tone: 'warning',
    ring: 'border-border ring-4 ring-border/40',
    dot: 'bg-subtle',
    icon: TriangleAlert,
    text: 'text-muted',
  },
};

/** The status look of a step: its device hold (a blocked step without a runner) wins over `blocked`. */
export function stepStatusMeta(status: WorkflowStepStatus, deviceHold?: StepDeviceHold | null): (typeof STEP_STATUS_META)[WorkflowStepStatus] {
  return status === 'blocked' && deviceHold ? STEP_DEVICE_HOLD_META[deviceHold] : STEP_STATUS_META[status];
}

export const RUN_STATUS_META: Record<WorkflowRunStatus, { label: string; tone: BadgeTone }> = {
  pending: labelled('runStatus.pending', { tone: 'neutral' }),
  running: labelled('runStatus.running', { tone: 'info' }),
  blocked: labelled('runStatus.blocked', { tone: 'waiting' }),
  succeeded: labelled('runStatus.succeeded', { tone: 'success' }),
  failed: labelled('runStatus.failed', { tone: 'danger' }),
  cancelled: labelled('runStatus.cancelled', { tone: 'neutral' }),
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
    return `[${formatTime(d, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}]`;
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return formatDateParts(iso, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function formatDuration(from: string | null | undefined, to: string | null | undefined): string {
  if (!from) return '–';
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
  if (!iso) return '–';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60_000);
  if (m < 1) return t('justNow');
  if (m < 60) return formatRelative(-m, 'minute', { style: 'short' });
  const h = Math.round(m / 60);
  if (h < 24) return formatRelative(-h, 'hour', { style: 'short' });
  return formatRelative(-Math.round(h / 24), 'day');
}
