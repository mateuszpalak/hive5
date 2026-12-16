import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { defineAction, defineAppPlugin, defineTool, type ActionDefinition, type AppContext, type SettingsField, type ToolDefinition, type WebhookRequest } from '@hive/plugin-sdk';
import type { ActionCheck, AppPoller, ReliableAppPlugin } from '@hive/plugin-sdk';
import { shortRef } from './extensions.ts';
import { breadcrumbs, formatExceptions, requestInfo, sentryEventSchema, stacktraceText, type FormattedException } from './stacktrace.ts';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export const settingsSchema = z.object({
  authToken: z.string().trim().min(1, 'Enter the Sentry token'),
  org: z.string().trim().regex(SLUG_RE, 'Sentry organization slug'),
  baseUrl: z.union([z.string().trim().url(), z.literal('')]).optional().transform((v) => (v || 'https://sentry.io').replace(/\/+$/, '')),
  webhookSecret: z.string().optional().default(''),
  projects: z.array(z.object({ projectId: z.string().min(1), sentryProject: z.string().trim().regex(SLUG_RE) })).optional().default([]),
});
export type SentrySettings = z.infer<typeof settingsSchema>;

export const settingsFields: SettingsField[] = [
  { key: 'authToken', label: 'Auth token', type: 'secret', required: true, help: 'Token of an internal integration (Settings → Developer Settings → Custom Integrations) with the Issue & Event: Read/Write permissions.', placeholder: 'sntrys_…' },
  { key: 'org', label: 'Organization (slug)', type: 'string', required: true, placeholder: 'my-company' },
  { key: 'webhookSecret', label: 'Integration Client Secret', type: 'secret', required: false, help: 'Used to verify the webhook signature (the Sentry-Hook-Signature header). Enable the "issue" webhook in the integration.' },
  { key: 'baseUrl', label: 'Sentry URL', type: 'url', required: false, placeholder: 'https://sentry.io', help: 'Change it for self-hosted or the EU region (https://de.sentry.io).' },
];

export class SentryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SentryError';
    this.status = status;
  }
}

async function api<S extends z.ZodType>(ctx: AppContext<SentrySettings>, method: string, path: string, schema: S, body?: unknown, signal?: AbortSignal): Promise<z.output<S>> {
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
    const parsedError = sentryErrorBodySchema.safeParse(parseJson(text));
    const detail = parsedError.success ? parsedError.data.detail : text.slice(0, 300);
    throw new SentryError(res.status, `Sentry API ${res.status}: ${detail || res.statusText}`);
  }
  const parsed = schema.safeParse(text ? parseJson(text) : {});
  if (!parsed.success) throw new SentryError(res.status, 'Sentry API: the answer has an unexpected format');
  return parsed.data;
}

async function issueApi<S extends z.ZodType>(ctx: AppContext<SentrySettings>, method: string, issueId: string, suffix: string, schema: S, body?: unknown, signal?: AbortSignal): Promise<z.output<S>> {
  const id = encodeURIComponent(issueId);
  try {
    return await api(ctx, method, `/api/0/organizations/${ctx.settings.org}/issues/${id}/${suffix}`, schema, body, signal);
  } catch (err) {
    if (err instanceof SentryError && err.status === 404) return api(ctx, method, `/api/0/issues/${id}/${suffix}`, schema, body, signal);
    throw err;
  }
}

const optional = <S extends z.ZodType>(schema: S) => schema.optional().catch(undefined);
const idValue = z.union([z.string(), z.number()]);

const sentryIssueSchema = z.looseObject({
  id: idValue,
  shortId: optional(z.string()),
  title: optional(z.string()),
  culprit: optional(z.string()),
  level: optional(z.string()),
  status: optional(z.string()),
  substatus: optional(z.string()),
  permalink: optional(z.string()),
  web_url: optional(z.string()),
  count: optional(idValue),
  userCount: optional(z.number()),
  firstSeen: optional(z.string()),
  lastSeen: optional(z.string()),
  platform: optional(z.string()),
  isUnhandled: optional(z.boolean()),
  metadata: optional(z.looseObject({ type: optional(z.string()), value: optional(z.string()), filename: optional(z.string()), function: optional(z.string()) })),
  project: optional(z.looseObject({ id: optional(idValue), slug: optional(z.string()), name: optional(z.string()) })),
  assignedTo: optional(z.looseObject({ name: optional(z.string()), email: optional(z.string()) }).nullable()),
});
type SentryIssue = z.output<typeof sentryIssueSchema>;

const sentryNoteSchema = z.looseObject({ id: optional(z.string()), data: optional(z.looseObject({ text: optional(z.string()) })) });
const sentryOrgSchema = z.looseObject({ name: optional(z.string()), slug: z.string() });
const sentryErrorBodySchema = z.looseObject({ detail: z.string() });
const itemList = z.array(z.unknown());

function validItems<S extends z.ZodType>(schema: S, items: readonly unknown[]): z.output<S>[] {
  return items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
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


const action = <I extends z.ZodType>(def: ActionDefinition<SentrySettings, I>): ActionDefinition<SentrySettings> => defineAction(def);

function exceptionsJson(exceptions: readonly FormattedException[]): Json[] {
  return exceptions.map((e) => ({
    type: e.type,
    value: e.value,
    totalFrames: e.totalFrames,
    frames: e.frames.map((f) => ({ location: f.location, function: f.function, inApp: f.inApp, ...(f.code !== undefined ? { code: f.code } : {}) })),
  }));
}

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

export function noteMarker(idempotencyKey: string): string {
  return `hive:${shortRef(idempotencyKey)}`;
}

const idempotencyKeyInput = z.string().min(1).max(300).optional().describe('Idempotency key (set by Hive5)');
const resolveInput = z.object({ issueId: z.string().min(1), inRelease: z.string().optional(), idempotencyKey: idempotencyKeyInput });
const commentInput = z.object({ issueId: z.string().min(1), text: z.string().min(1).max(10_000), idempotencyKey: idempotencyKeyInput });

const actionChecks: Record<string, ActionCheck<SentrySettings>> = {
  'sentry.resolve': {
    async check(ctx, raw) {
      const input = resolveInput.parse(raw);
      const issue = await issueApi(ctx, 'GET', input.issueId, '', sentryIssueSchema);
      if (issue.status === 'resolved') return { status: 'found', output: { issueId: input.issueId, status: 'resolved' } };
      return { status: 'not_found' };
    },
  },
  'sentry.comment': {
    async check(ctx, raw, key) {
      const input = commentInput.parse(raw);
      const notes = validItems(sentryNoteSchema, await issueApi(ctx, 'GET', input.issueId, 'comments/', itemList));
      const marker = noteMarker(key);
      const found = notes.find((n) => typeof n.data?.text === 'string' && n.data.text.includes(marker));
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
      const issues = validItems(sentryIssueSchema, await api(ctx, 'GET', `/api/0/organizations/${ctx.settings.org}/issues/?${search.toString()}`, itemList, undefined, signal));
      const wanted = new Set(
        (Array.isArray(params['projects']) ? params['projects'].filter((p): p is string => typeof p === 'string') : ctx.settings.projects.map((p) => p.sentryProject)).map((p) => p.toLowerCase()),
      );
      let newest: string | null = since;
      const fresh: SentryIssue[] = [];
      for (const issue of issues) {
        if (!issue.firstSeen || Number.isNaN(Date.parse(issue.firstSeen))) continue;
        if (!newest || Date.parse(issue.firstSeen) > Date.parse(newest)) newest = issue.firstSeen;
        if (!since || Date.parse(issue.firstSeen) <= Date.parse(since)) continue;
        if (wanted.size && !wanted.has((issue.project?.slug ?? '').toLowerCase())) continue;
        fresh.push(issue);
      }
      fresh.sort((a, b) => Date.parse(a.firstSeen!) - Date.parse(b.firstSeen!));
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
        const issue = await issueApi(ctx, 'GET', input.issueId, '', sentryIssueSchema, undefined, call.signal);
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
        const event = await issueApi(ctx, 'GET', input.issueId, 'events/latest/', sentryEventSchema, undefined, call.signal);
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
            exceptions: exceptionsJson(exceptions),
            breadcrumbs: breadcrumbs(event),
          },
        };
      },
    }),
  ];

  return {
    slug: 'sentry',
    name: 'Sentry',
    settingsSchema,
    settingsFields,

    async testConnection(ctx) {
      const org = await api(ctx, 'GET', `/api/0/organizations/${ctx.settings.org}/`, sentryOrgSchema);
      return { ok: true, message: `Connected to the Sentry organization "${org.name ?? org.slug}"` };
    },

    tools,

    actions: {
      'sentry.resolve': action({
        description: 'Mark an error in Sentry as resolved',
        inputSchema: resolveInput,
        async run(ctx, input) {
          const body = input.inRelease ? { status: 'resolved', statusDetails: { inRelease: input.inRelease } } : { status: 'resolved' };
          const issue = await issueApi(ctx, 'PUT', input.issueId, '', sentryIssueSchema, body);
          return { issueId: input.issueId, status: issue.status ?? 'resolved' };
        },
      }),
      'sentry.comment': action({
        description: 'Add a note to an error in Sentry',
        inputSchema: commentInput,
        async run(ctx, input) {
          const text = input.idempotencyKey ? `${input.text.replace(/\s+$/, '')}\n\n_${noteMarker(input.idempotencyKey)}_` : input.text;
          const note = await issueApi(ctx, 'POST', input.issueId, 'comments/', sentryNoteSchema, { text });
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
          const parsedIssue = sentryIssueSchema.safeParse(body.data?.['issue']);
          const issue = parsedIssue.success ? parsedIssue.data : null;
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
