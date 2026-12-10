import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { WebhookRequest } from '@hive/plugin-sdk';
import { apiErrorBody, type Id, type JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError, routeParams, sm } from '../../sdk.ts';
import type { AutomationEngine } from './engine.ts';
import type { Integrations } from './integrations.ts';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const slugParams = z.object({ slug: z.string() });
const originalContentType = new WeakMap<FastifyRequest, string | undefined>();

function parseBody(raw: string, contentType: string | undefined): unknown {
  if (!raw) return {};
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === 'application/x-www-form-urlencoded') {
    const params = new URLSearchParams(raw);
    const payload = params.get('payload');
    if (payload) {
      try {
        return JSON.parse(payload) as unknown;
      } catch {
        return {};
      }
    }
    return Object.fromEntries(params);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

export function registerWebhookRoutes(
  ctx: ModuleContext,
  deps: { integrations: Integrations; engine: AutomationEngine; onEvents?: (orgId: Id, slug: string, events: { event: string; payload: JsonObject }[]) => void },
): void {
  ctx.rootApp.post(
    '/api/plugins/:slug/webhook',
    {
      config: { rateLimit: { max: 300, timeWindow: '1 minute' } },
      preParsing: async (req, _reply, payload) => {
        originalContentType.set(req, req.headers['content-type']);
        req.headers['content-type'] = 'text/plain; charset=utf-8';
        return payload;
      },
    },
    async (req: FastifyRequest, reply) => {
      const { slug } = routeParams(req, slugParams);
      if (!SLUG_RE.test(slug)) return reply.status(404).send(apiErrorBody('not_found', 'Unknown integration'));
      const contentType = originalContentType.get(req);
      if (contentType !== undefined) req.headers['content-type'] = contentType;
      const rawBody = typeof req.body === 'string' ? req.body : '';
      const query = Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      const request: WebhookRequest = {
        headers: req.headers,
        rawBody,
        body: parseBody(rawBody, contentType),
        query,
      };
      const result = await deps.integrations.receiveWebhook(slug, request, query['org']);
      if (result === 'unknown_app') return reply.status(404).send(apiErrorBody('not_found', 'The integration does not support webhooks'));
      if (result === 'unauthorized') {
        ctx.log.warn({ slug, ip: req.ip }, 'webhook signature rejected');
        return reply.status(401).send(apiErrorBody('invalid_signature', 'Invalid webhook signature'));
      }
      if ((await ctx.services.optional('modules')?.isEnabled(result.orgId, 'automations')) === false) {
        throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'automations' }), { module: 'automations' });
      }
      const runIds: Id[] = [];
      for (const event of result.events) {
        const res = await deps.engine.emitTrigger({ orgId: result.orgId, kind: 'webhook', source: slug, event: event.event, payload: event.payload });
        runIds.push(...res.runIds);
        await ctx.bus.emit('integration.event', { orgId: result.orgId, app: slug, event: event.event, payload: event.payload });
      }
      deps.onEvents?.(result.orgId, slug, result.events);
      return reply.status(202).send({ accepted: result.events.length, events: result.events.map((e) => e.event), runIds });
    },
  );
}
