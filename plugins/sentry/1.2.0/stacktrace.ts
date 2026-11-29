/** Turn a Sentry event (API JSON) into a compact, agent-friendly structure + readable stacktrace. */

export interface SentryFrame {
  filename?: string | null;
  absPath?: string | null;
  module?: string | null;
  function?: string | null;
  lineNo?: number | null;
  colNo?: number | null;
  inApp?: boolean | null;
  context?: [number, string][] | null;
  vars?: Record<string, unknown> | null;
}

export interface SentryEventEntry {
  type: string;
  data: unknown;
}

export interface SentryEvent {
  id?: string;
  eventID?: string;
  groupID?: string;
  title?: string;
  message?: string;
  platform?: string;
  dateCreated?: string;
  culprit?: string;
  release?: { version?: string } | string | null;
  environment?: string;
  tags?: { key: string; value: string }[];
  user?: { id?: string; email?: string; username?: string; ip_address?: string } | null;
  entries?: SentryEventEntry[];
  contexts?: Record<string, unknown>;
}

export interface FormattedFrame {
  location: string;
  function: string;
  inApp: boolean;
  code?: string;
}

export interface FormattedException {
  type: string;
  value: string;
  frames: FormattedFrame[];
  /** total frames before truncation */
  totalFrames: number;
}

function frameLocation(f: SentryFrame): string {
  const file = f.filename || f.absPath || f.module || '?';
  return `${file}${f.lineNo ? `:${f.lineNo}` : ''}${f.colNo ? `:${f.colNo}` : ''}`;
}

/**
 * Format exception entries. Frames are listed most recent call first; in-app frames are kept
 * preferentially when truncating to `maxFrames`.
 */
export function formatExceptions(event: SentryEvent, maxFrames = 30): FormattedException[] {
  const entry = event.entries?.find((e) => e.type === 'exception');
  const values = ((entry?.data as { values?: unknown[] } | undefined)?.values ?? []) as {
    type?: string;
    value?: string;
    module?: string;
    stacktrace?: { frames?: SentryFrame[] } | null;
  }[];
  return values
    .slice()
    .reverse() // Sentry lists the outermost (cause) exception first; show the raised one first
    .map((v) => {
      const frames = (v.stacktrace?.frames ?? []).slice().reverse();
      let kept = frames;
      if (frames.length > maxFrames) {
        const inApp = frames.filter((f) => f.inApp);
        if (inApp.length >= maxFrames) {
          kept = inApp.slice(0, maxFrames);
        } else {
          let otherBudget = maxFrames - inApp.length;
          kept = frames.filter((f) => f.inApp || otherBudget-- > 0);
        }
      }
      return {
        type: v.type ?? 'Error',
        value: v.value ?? '',
        totalFrames: frames.length,
        frames: kept.map((f) => {
          const line = f.context?.find(([n]) => n === f.lineNo)?.[1];
          return {
            location: frameLocation(f),
            function: f.function || '<anonymous>',
            inApp: !!f.inApp,
            ...(line !== undefined ? { code: line.trim() } : {}),
          };
        }),
      };
    });
}

export function stacktraceText(exceptions: FormattedException[]): string {
  if (exceptions.length === 0) return '(brak stacktrace w zdarzeniu)';
  return exceptions
    .map((e) => {
      const lines = e.frames.map((f) => `  ${f.inApp ? '→' : ' '} at ${f.function} (${f.location})${f.code ? `\n        ${f.code}` : ''}`);
      const more = e.totalFrames > e.frames.length ? `\n  … pominięto ${e.totalFrames - e.frames.length} ramek` : '';
      return `${e.type}: ${e.value}\n${lines.join('\n')}${more}`;
    })
    .join('\n\nSpowodowane przez / powiązane:\n');
}

export function breadcrumbs(event: SentryEvent, limit = 10): { timestamp: string | null; category: string; message: string; level: string }[] {
  const entry = event.entries?.find((e) => e.type === 'breadcrumbs');
  const values = ((entry?.data as { values?: unknown[] } | undefined)?.values ?? []) as {
    timestamp?: string;
    category?: string;
    message?: string;
    level?: string;
    data?: unknown;
  }[];
  return values.slice(-limit).map((b) => ({
    timestamp: b.timestamp ?? null,
    category: b.category ?? '',
    message: b.message ?? (b.data ? JSON.stringify(b.data).slice(0, 300) : ''),
    level: b.level ?? 'info',
  }));
}

export function requestInfo(event: SentryEvent): { method?: string; url?: string } | null {
  const entry = event.entries?.find((e) => e.type === 'request');
  const data = entry?.data as { method?: string; url?: string } | undefined;
  if (!data) return null;
  return { ...(data.method ? { method: data.method } : {}), ...(data.url ? { url: data.url } : {}) };
}
