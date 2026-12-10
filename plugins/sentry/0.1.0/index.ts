import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { defineAppPlugin, defineTool, type ActionDefinition, type AppContext, type AppPlugin, type SettingsField, type ToolDefinition, type WebhookRequest } from '@hive/plugin-sdk';
import { shortRef, type ActionCheck, type AppPoller, type ReliableAppPlugin } from './extensions.ts';
import { breadcrumbs, formatExceptions, requestInfo, stacktraceText, type SentryEvent } from './stacktrace.ts';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export const settingsSchema = z.object({
  authToken: z.string().trim().min(1, 'Enter the Sentry token'),
  org: z.string().trim().regex(SLUG_RE, 'Sentry organization slug'),
  baseUrl: z.union([z.string().trim().url(), z.literal('')]).optional().transform((v) => (v || 'https://sentry.io').replace(/\/+$/, '')),
  webhookSecret: z.string().optional().default(''),
  /** Hive project → Sentry project slug mapping */
  projects: z.array(z.object({ projectId: z.string().min(1), sentryProject: z.string().trim().regex(SLUG_RE) })).optional().default([]),
});
export type SentrySettings = z.infer<typeof settingsSchema>;

export const settingsFields: SettingsField[] = [
  { key: 'authToken', label: 'Auth token', type: 'secret', required: true, help: 'Token of an internal integration (Settings → Developer Settings → Custom Integrations) with the Issue & Event: Read/Write permissions.', placeholder: 'sntrys_…' },
  { key: 'org', label: 'Organization (slug)', type: 'string', required: true, placeholder: 'my-company' },
  { key: 'webhookSecret', label: 'Integration Client Secret', type: 'secret', required: false, help: 'Used to verify the webhook signature (the Sentry-Hook-Signature header). Enable the "issue" webhook in the integration.' },
  { key: 'baseUrl', label: 'Sentry URL', type: 'url', required: false, placeholder: 'https://sentry.io', help: 'Change it for self-hosted or the EU region (https://de.sentry.io).' },
];

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

export class SentryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SentryError';
    this.status = status;
  }
}

async function api<T>(ctx: AppContext<SentrySettings>, method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await ctx.fetch(`${ctx.settings.baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${ctx.settings.authToken}`,
      accept: 'application/json',
      'user-agent': 'Hive-Sentry-Integration',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      detail = (JSON.parse(text) as { detail?: string }).detail ?? detail;
    } catch {
      /* not json */
    }
    throw new SentryError(res.status, `Sentry API ${res.status}: ${detail || res.statusText}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** Org-scoped endpoint first, legacy `/api/0/issues/…` on 404 (older self-hosted versions). */
async function issueApi<T>(ctx: AppContext<SentrySettings>, method: string, issueId: string, suffix: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const id = encodeURIComponent(issueId);
  try {
    return await api<T>(ctx, method, `/api/0/organizations/${ctx.settings.org}/issues/${id}/${suffix}`, body, signal);
  } catch (err) {
    if (err instanceof SentryError && err.status === 404) return api<T>(ctx, method, `/api/0/issues/${id}/${suffix}`, body, signal);
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------------------------

interface SentryIssue {
  id: string | number;
  shortId?: string;
  title?: string;
  culprit?: string;
  level?: string;
  status?: string;
  substatus?: string;
  permalink?: string;
  web_url?: string;
  count?: string | number;
  userCount?: number;
  firstSeen?: string;
  lastSeen?: string;
  platform?: string;
  isUnhandled?: boolean;
  metadata?: { type?: string; value?: string; filename?: string; function?: string };
  project?: { id?: string | number; slug?: string; name?: string };
  assignedTo?: { name?: string; email?: string } | null;
}

export function normalizeIssue(issue: SentryIssue): JsonObject {
  return {
    id: String(issue.id),
    shortId: issue.shortId ?? null,
    title: issue.title ?? issue.metadata?.type ?? 'Error',
    culprit: issue.culprit ?? null,
    level: issue.level ?? null,
    status: issue.status ?? null,
    substatus: issue.substatus ?? null,
    url: issue.web_url ?? issue.permalink ?? null,
    count: issue.count !== undefined ? Number(issue.count) : null,
    userCount: issue.userCount ?? null,
    firstSeen: issue.firstSeen ?? null,
    lastSeen: issue.lastSeen ?? null,
    platform: issue.platform ?? null,
    unhandled: issue.isUnhandled ?? null,
    type: issue.metadata?.type ?? null,
    value: issue.metadata?.value ?? null,
    project: issue.project?.slug ?? null,
    assignedTo: issue.assignedTo?.email ?? issue.assignedTo?.name ?? null,
  };
}

/** Verify `Sentry-Hook-Signature` = hex HMAC-SHA256(client secret, raw body). */
export function verifySignature(secret: string, rawBody: string, signature: string | undefined): boolean {
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function header(req: WebhookRequest, name: string): string | undefined {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

function projectFor(settings: SentrySettings, sentryProject: string | null): string | null {
  if (!sentryProject) return null;
  return settings.projects.find((p) => p.sentryProject.toLowerCase() === sentryProject.toLowerCase())?.projectId ?? null;
}


/** Keeps the zod input type of an action (the AppPlugin record erases it). */
function action<I extends z.ZodType>(def: ActionDefinition<SentrySettings, I>): ActionDefinition<SentrySettings> {
  return def as unknown as ActionDefinition<SentrySettings>;
}

// ---------------------------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------------------------

/** Same payload for webhook deliveries and polling (dedupeKey identical → no double automation runs). */
export function issuePayload(settings: SentrySettings, input: { action: string; issue: SentryIssue; actor?: string | null; via: 'webhook' | 'poll' }): JsonObject {
  const normalized = normalizeIssue(input.issue);
  const sentryProject = (normalized['project'] as string | null) ?? null;
  const projectId = projectFor(settings, sentryProject);
  return {
    action: input.action,
    issue: normalized,
    sentryProject,
    ...(projectId ? { projectId } : {}),
    actor: input.actor ?? null,
    via: input.via,
    external: { kind: 'sentry', id: String(input.issue.id), url: (normalized['url'] as string | null) ?? '' },
    dedupeKey: `sentry:issue:${input.issue.id}:${input.action}`,
  };
}

/** Visible reference appended to Sentry notes (Sentry shows note text as is). */
export function noteMarker(idempotencyKey: string): string {
  return `hive:${shortRef(idempotencyKey)}`;
}

const idempotencyKeyInput = z.string().min(1).max(300).optional().describe('Idempotency key (set by Hive5)');
const resolveInput = z.object({ issueId: z.string().min(1), inRelease: z.string().optional(), idempotencyKey: idempotencyKeyInput });
const commentInput = z.object({ issueId: z.string().min(1), text: z.string().min(1).max(10_000), idempotencyKey: idempotencyKeyInput });

const actionChecks: Record<string, ActionCheck<SentrySettings>> = {
  'sentry.resolve': {
    // resolving twice is harmless: report "found" when it is resolved already, else safe to repeat
    async check(ctx, raw) {
      const input = resolveInput.parse(raw);
      const issue = await issueApi<SentryIssue>(ctx, 'GET', input.issueId, '');
      if (issue.status === 'resolved') return { status: 'found', output: { issueId: input.issueId, status: 'resolved' } };
      return { status: 'not_found' };
    },
  },
  'sentry.comment': {
    async check(ctx, raw, key) {
      const input = commentInput.parse(raw);
      const notes = await issueApi<{ id?: string; data?: { text?: string } }[]>(ctx, 'GET', input.issueId, 'comments/');
      const marker = noteMarker(key);
      const found = (Array.isArray(notes) ? notes : []).find((n) => typeof n.data?.text === 'string' && n.data.text.includes(marker));
      return found ? { status: 'found', output: { issueId: input.issueId, noteId: found.id ?? null } } : { status: 'not_found' };
    },
  },
};

const pollers: Record<string, AppPoller<SentrySettings>> = {
  issues: {
    description: 'New errors (issues) in Sentry',
    events: ['issue.created'],
    defaultIntervalSeconds: 300,
    async poll(ctx, { cursor, params, signal }) {
      const since = cursor && !Number.isNaN(Date.parse(cursor)) ? cursor : null;
      const query = ['is:unresolved', typeof params['query'] === 'string' ? params['query'] : ''].filter(Boolean).join(' ');
      const search = new URLSearchParams({ query, sort: 'new', statsPeriod: '14d', limit: '100' });
      const issues = await api<SentryIssue[]>(ctx, 'GET', `/api/0/organizations/${ctx.settings.org}/issues/?${search.toString()}`, undefined, signal);
      const wanted = new Set(
        (Array.isArray(params['projects']) ? params['projects'].filter((p): p is string => typeof p === 'string') : ctx.settings.projects.map((p) => p.sentryProject)).map((p) => p.toLowerCase()),
      );
      // cursor = newest firstSeen (Sentry's clock); the baseline is the newest existing issue
      let newest: string | null = since;
      const fresh: SentryIssue[] = [];
      for (const issue of Array.isArray(issues) ? issues : []) {
        if (!issue.firstSeen || Number.isNaN(Date.parse(issue.firstSeen))) continue;
        if (!newest || Date.parse(issue.firstSeen) > Date.parse(newest)) newest = issue.firstSeen;
        if (!since || Date.parse(issue.firstSeen) <= Date.parse(since)) continue;
        if (wanted.size && !wanted.has((issue.project?.slug ?? '').toLowerCase())) continue;
        fresh.push(issue);
      }
      fresh.sort((a, b) => Date.parse(a.firstSeen!) - Date.parse(b.firstSeen!));
      // first poll: only the baseline (issues that already exist are not "new")
      const events = since ? fresh.map((issue) => ({ event: 'issue.created', payload: issuePayload(ctx.settings, { action: 'created', issue, via: 'poll' }) })) : [];
      return { events, cursor: newest ?? new Date().toISOString() };
    },
  },
};

export function createSentryPlugin(): ReliableAppPlugin<SentrySettings> {
  const tools = (ctx: AppContext<SentrySettings>): ToolDefinition[] => [
    defineTool({
      name: 'sentry_get_issue',
      description: 'Fetches the details of an error (issue) from Sentry: title, level, number of occurrences, first/last occurrence, link.',
      readOnly: true,
      inputSchema: z.object({ issueId: z.string().min(1).describe('Sentry issue ID (for example 4512345678) or short ID') }),
      async handler(input, call) {
        const issue = await issueApi<SentryIssue>(ctx, 'GET', input.issueId, '', undefined, call.signal);
        return { content: normalizeIssue(issue) };
      },
    }),
    defineTool({
      name: 'sentry_get_latest_event',
      description: 'Fetches the latest event of an error with the stack trace (application frames marked →), tags, breadcrumbs and release.',
      readOnly: true,
      inputSchema: z.object({
        issueId: z.string().min(1),
        maxFrames: z.number().int().min(5).max(200).optional(),
      }),
      async handler(input, call) {
        const event = await issueApi<SentryEvent>(ctx, 'GET', input.issueId, 'events/latest/', undefined, call.signal);
        const exceptions = formatExceptions(event, input.maxFrames ?? 30);
        const release = typeof event.release === 'string' ? event.release : (event.release?.version ?? null);
        return {
          content: {
            eventId: event.eventID ?? event.id ?? null,
            issueId: event.groupID ?? input.issueId,
            title: event.title ?? null,
            message: event.message ?? null,
            culprit: event.culprit ?? null,
            platform: event.platform ?? null,
            dateCreated: event.dateCreated ?? null,
            release,
            environment: event.environment ?? event.tags?.find((t) => t.key === 'environment')?.value ?? null,
            tags: Object.fromEntries((event.tags ?? []).slice(0, 40).map((t) => [t.key, t.value])),
            user: event.user ? { id: event.user.id ?? null, email: event.user.email ?? null } : null,
            request: requestInfo(event),
            stacktrace: stacktraceText(exceptions),
            exceptions: exceptions as unknown as Json,
            breadcrumbs: breadcrumbs(event),
          },
        };
      },
    }),
  ];

  return {
    slug: 'sentry',
    name: 'Sentry',
    settingsSchema: settingsSchema as unknown as z.ZodType<SentrySettings>,
    settingsFields,

    async testConnection(ctx) {
      const org = await api<{ name?: string; slug: string }>(ctx, 'GET', `/api/0/organizations/${ctx.settings.org}/`);
      return { ok: true, message: `Connected to the Sentry organization "${org.name ?? org.slug}"` };
    },

    tools,

    actions: {
      'sentry.resolve': action({
        description: 'Mark an error in Sentry as resolved',
        inputSchema: resolveInput,
        async run(ctx, input) {
          const body = input.inRelease ? { status: 'resolved', statusDetails: { inRelease: input.inRelease } } : { status: 'resolved' };
          const issue = await issueApi<SentryIssue>(ctx, 'PUT', input.issueId, '', body);
          return { issueId: input.issueId, status: issue.status ?? 'resolved' };
        },
      }),
      'sentry.comment': action({
        description: 'Add a note to an error in Sentry',
        inputSchema: commentInput,
        async run(ctx, input) {
          const text = input.idempotencyKey ? `${input.text.replace(/\s+$/, '')}\n\n_${noteMarker(input.idempotencyKey)}_` : input.text;
          const note = await issueApi<{ id?: string }>(ctx, 'POST', input.issueId, 'comments/', { text });
          return { issueId: input.issueId, noteId: note.id ?? null };
        },
      }),
    },

    actionChecks,
    pollers,

    webhook: {
      verify(ctx, req) {
        return verifySignature(ctx.settings.webhookSecret, req.rawBody, header(req, 'sentry-hook-signature'));
      },
      async handle(ctx, req) {
        const resource = header(req, 'sentry-hook-resource');
        const body = (req.body ?? {}) as { action?: string; data?: Record<string, unknown>; actor?: { name?: string } };
        if (resource === 'issue') {
          const issue = body.data?.['issue'] as SentryIssue | undefined;
          if (!issue?.id || !body.action) return [];
          return [{ event: `issue.${body.action}`, payload: issuePayload(ctx.settings, { action: body.action, issue, actor: body.actor?.name ?? null, via: 'webhook' }) }];
        }
        if (resource === 'event_alert') {
          const event = body.data?.['event'] as
            | { issue_id?: string | number; title?: string; web_url?: string; level?: string; culprit?: string; project?: string | number; event_id?: string; platform?: string }
            | undefined;
          const rule = (body.data?.['triggered_rule'] as string | undefined) ?? null;
          if (!event?.issue_id) return [];
          const issueId = String(event.issue_id);
          // event_alert carries a project id, not a slug: map only through the explicit "project" tag if present
          return [
            {
              event: 'event_alert.triggered',
              payload: {
                action: 'triggered',
                issue: { id: issueId, title: event.title ?? 'Error', url: event.web_url ?? null, level: event.level ?? null, culprit: event.culprit ?? null, platform: event.platform ?? null },
                alert: { rule, eventId: event.event_id ?? null },
                external: { kind: 'sentry', id: issueId, url: event.web_url ?? '' },
                dedupeKey: `sentry:alert:${issueId}:${event.event_id ?? rule ?? ''}`,
              },
            },
          ];
        }
        ctx.log.debug({ resource }, 'ignored Sentry webhook resource');
        return [];
      },
    },
  };
}

export default defineAppPlugin<SentrySettings>(() => createSentryPlugin());
