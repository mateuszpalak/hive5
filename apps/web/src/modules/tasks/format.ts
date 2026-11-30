import type { RunStatus, TaskLink, TaskPriority, TaskSourceKind } from '@hive/contracts';
import type { TaskActivity } from './types';

export const PRIORITIES: TaskPriority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: 'Pilny',
  high: 'Wysoki',
  medium: 'Średni',
  low: 'Niski',
  none: 'Brak',
};

/** Tailwind text colour per priority (tokens where possible). */
export const PRIORITY_TONE: Record<TaskPriority, string> = {
  urgent: 'text-danger',
  high: 'text-warning',
  medium: 'text-info',
  low: 'text-muted',
  none: 'text-subtle',
};

export const SOURCE_LABEL: Record<TaskSourceKind, string> = {
  hive: 'Hive5',
  linear: 'Linear',
  sentry: 'Sentry',
  github: 'GitHub',
};

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: 'W kolejce',
  running: 'W toku',
  blocked: 'Czeka na człowieka',
  waiting_for_runner: 'Czeka na urządzenie',
  succeeded: 'Zakończony',
  failed: 'Błąd',
  cancelled: 'Anulowany',
};

export const WORKFLOW_STATUS_LABEL: Record<string, string> = {
  pending: 'Oczekuje',
  running: 'W toku',
  blocked: 'Czeka na akceptację',
  succeeded: 'Zakończony',
  failed: 'Błąd',
  cancelled: 'Anulowany',
};

const rtf = new Intl.RelativeTimeFormat('pl', { numeric: 'auto' });

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'przed chwilą';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 7 * 86_400) return rtf.format(Math.round(diff / 86_400), 'day');
  return new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', year: abs > 300 * 86_400 ? 'numeric' : undefined });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** <input type="date"> value ↔ ISO (midnight UTC). */
export function dateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}
export function dateFromInput(value: string): string | null {
  return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : null;
}

export function isOverdue(iso: string | null, now = Date.now()): boolean {
  return !!iso && Date.parse(iso) + 86_400_000 < now;
}

export interface LinkView {
  label: string;
  /** in-app path */
  to?: string;
  /** external URL */
  href?: string;
}

export function linkView(link: TaskLink): LinkView {
  switch (link.kind) {
    case 'message':
      return { label: 'Wiadomość w czacie', to: `/chat/${link.channelId}?message=${link.messageId}` };
    case 'workflow_run':
      return { label: 'Przebieg workflow', to: `/workflows/runs/${link.runId}` };
    case 'knowledge':
      return { label: 'Dokument wiedzy', to: `/knowledge/doc/${link.docId}` };
    case 'url':
      return { label: link.title || link.url.replace(/^https?:\/\//, ''), href: link.url };
  }
}

const FIELD_LABEL: Record<string, string> = { title: 'tytuł', description: 'opis', dueAt: 'termin', links: 'powiązania' };

/** Human readable activity line (without the actor name). */
export function activityText(a: TaskActivity, resolveName: (kind: 'user' | 'agent', id: string) => string): string {
  const d = a.data as Record<string, unknown>;
  const actorName = (v: unknown) => {
    const x = v as { kind?: 'user' | 'agent'; id?: string } | null;
    return x && x.kind && x.id ? resolveName(x.kind, x.id) : 'nikogo';
  };
  const fromLinear = d['origin'] === 'linear' ? ' (z Linear)' : '';
  switch (a.kind) {
    case 'created':
      return d['source'] && d['source'] !== 'hive' ? `utworzył(a) zadanie ze źródła ${SOURCE_LABEL[d['source'] as TaskSourceKind] ?? d['source']}` : 'utworzył(a) zadanie';
    case 'updated':
      return `zmienił(a) ${((d['fields'] as string[] | undefined) ?? []).map((f) => FIELD_LABEL[f] ?? f).join(', ')}${fromLinear}`;
    case 'status_changed':
      return `przeniósł(a) z „${String(d['fromName'] ?? d['from'])}” do „${String(d['toName'] ?? d['to'])}”${fromLinear}`;
    case 'assigned':
      return d['to'] ? `przypisał(a) do: ${actorName(d['to'])}${fromLinear}` : `usunął(-ęła) przypisanie${fromLinear}`;
    case 'priority_changed':
      return `zmienił(a) priorytet na ${PRIORITY_LABEL[d['to'] as TaskPriority] ?? String(d['to'])}${fromLinear}`;
    case 'labels_changed': {
      const added = (d['added'] as string[] | undefined) ?? [];
      const removed = (d['removed'] as string[] | undefined) ?? [];
      const parts = [added.length ? `dodał(a) etykiety: ${added.join(', ')}` : '', removed.length ? `usunął(-ęła) etykiety: ${removed.join(', ')}` : ''].filter(Boolean);
      return parts.join('; ') + fromLinear;
    }
    case 'commented':
      return 'skomentował(a)';
    case 'agent_run_started':
      return `uruchomił(a) agenta ${String(d['agentName'] ?? '')}`.trim();
    case 'agent_run_finished':
      return `zakończył(a) pracę: ${RUN_STATUS_LABEL[d['status'] as RunStatus] ?? String(d['status'])}${d['error'] ? ` — ${String(d['error'])}` : ''}`;
    case 'workflow_started':
      return d['error'] ? `nie udało się uruchomić workflow: ${String(d['error'])}` : 'uruchomił(a) workflow';
    case 'workflow_finished':
      return `workflow zakończony: ${WORKFLOW_STATUS_LABEL[String(d['status'])] ?? String(d['status'])}`;
    case 'linear_synced':
      return `zsynchronizowano z Linear (${String(d['identifier'] ?? '')})`;
    case 'linear_pushed':
      return `zaktualizowano status w Linear: ${String(d['stateName'] ?? '')}`;
    case 'linear_push_failed':
      return `nie udało się wysłać statusu do Linear: ${String(d['error'] ?? '')}`;
    case 'linear_removed':
      return 'zgłoszenie zostało usunięte w Linear';
    case 'repo_changed':
      return d['to'] ? `ustawił(a) repozytorium „${String(d['toName'] ?? d['to'])}”` : `usunął(-ęła) repozytorium${d['fromName'] ? ` „${String(d['fromName'])}”` : ''}`;
    case 'board_changed':
      return `przeniósł(a) z tablicy „${String(d['fromName'] ?? d['from'])}” na „${String(d['toName'] ?? d['to'])}”`;
    default:
      return a.kind;
  }
}
