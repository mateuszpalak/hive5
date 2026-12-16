import { z } from 'zod';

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

const optional = <S extends z.ZodType>(schema: S) => schema.optional().catch(undefined);

const sentryEventEntrySchema = z.object({ type: z.string(), data: z.unknown() });

export const sentryEventSchema = z.looseObject({
  id: optional(z.string()),
  eventID: optional(z.string()),
  groupID: optional(z.string()),
  title: optional(z.string()),
  message: optional(z.string()),
  platform: optional(z.string()),
  dateCreated: optional(z.string()),
  culprit: optional(z.string()),
  release: optional(z.union([z.looseObject({ version: optional(z.string()) }), z.string()]).nullable()),
  environment: optional(z.string()),
  tags: optional(z.array(z.object({ key: z.string(), value: z.string() }))),
  user: optional(z.looseObject({ id: optional(z.string()), email: optional(z.string()), username: optional(z.string()), ip_address: optional(z.string()) }).nullable()),
  entries: optional(z.array(sentryEventEntrySchema)),
  contexts: optional(z.record(z.string(), z.unknown())),
});
export type SentryEvent = z.output<typeof sentryEventSchema>;
export type SentryEventEntry = z.output<typeof sentryEventEntrySchema>;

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
  totalFrames: number;
}

function frameLocation(f: SentryFrame): string {
  const file = f.filename || f.absPath || f.module || '?';
  return `${file}${f.lineNo ? `:${f.lineNo}` : ''}${f.colNo ? `:${f.colNo}` : ''}`;
}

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
    .reverse()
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
  if (exceptions.length === 0) return '(no stack trace in the event)';
  return exceptions
    .map((e) => {
      const lines = e.frames.map((f) => `  ${f.inApp ? '→' : ' '} at ${f.function} (${f.location})${f.code ? `\n        ${f.code}` : ''}`);
      const more = e.totalFrames > e.frames.length ? `\n  … ${e.totalFrames - e.frames.length} frames omitted` : '';
      return `${e.type}: ${e.value}\n${lines.join('\n')}${more}`;
    })
    .join('\n\nCaused by / related:\n');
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
