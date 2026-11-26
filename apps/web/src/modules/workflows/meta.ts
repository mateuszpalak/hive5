import { Bot, CircleCheck, CirclePlay, ClipboardCheck, GitBranch, ShieldCheck, Zap, type LucideIcon } from 'lucide-react';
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

export const STEP_STATUS_META: Record<WorkflowStepStatus, { label: string; tone: BadgeTone; ring: string; dot: string }> = {
  pending: { label: 'Oczekuje', tone: 'neutral', ring: 'border-border', dot: 'bg-status-idle' },
  running: { label: 'W toku', tone: 'info', ring: 'border-status-working ring-4 ring-status-working/20', dot: 'bg-status-working animate-pulse' },
  blocked: { label: 'Czeka na człowieka', tone: 'warning', ring: 'border-status-blocked ring-4 ring-status-blocked/25', dot: 'bg-status-blocked animate-pulse' },
  needs_review: { label: 'Do przeglądu', tone: 'warning', ring: 'border-status-blocked border-dashed ring-4 ring-status-blocked/20', dot: 'bg-status-blocked' },
  succeeded: { label: 'Gotowe', tone: 'success', ring: 'border-status-done', dot: 'bg-status-done' },
  failed: { label: 'Błąd', tone: 'danger', ring: 'border-danger ring-4 ring-danger/15', dot: 'bg-danger' },
  skipped: { label: 'Pominięty', tone: 'neutral', ring: 'border-dashed border-border opacity-60', dot: 'bg-surface-3' },
};

export const RUN_STATUS_META: Record<WorkflowRunStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Oczekuje', tone: 'neutral' },
  running: { label: 'W toku', tone: 'info' },
  blocked: { label: 'Czeka na decyzję', tone: 'warning' },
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
