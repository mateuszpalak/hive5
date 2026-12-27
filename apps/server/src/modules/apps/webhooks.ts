import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { WebhookRequest } from '@hive/plugin-sdk';
import { apiErrorBody, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { routeParams, moduleOff, WEBHOOK_RATE_LIMIT } from '../../sdk.ts';
import type { AppsCore } from './service.ts';

const MAX_WEBHOOK_BODY = 5 * 1024 * 1024;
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

export function registerWebhookRoutes(ctx: ModuleContext, apps: AppsCore): void {
  ctx.rootApp.post(
    '/api/plugins/:slug/webhook',
    {
      config: WEBHOOK_RATE_LIMIT,
      bodyLimit: MAX_WEBHOOK_BODY,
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
      const result = await apps.receiveWebhook(slug, request, query['org'], async (orgId, events) => {
        const automations = ctx.services.optional('appAutomations');
        if (!automations || !(await automations.isOn(orgId))) throw moduleOff('automations');
        const runIds: Id[] = [];
        for (const event of events) {
          const res = await automations.emitTrigger({ orgId, kind: 'webhook', source: slug, event: event.event, payload: event.payload });
          runIds.push(...res.runIds);
          await ctx.bus.emit('integration.event', { orgId, app: slug, event: event.event, payload: event.payload });
        }
        return { accepted: events.length, events: events.map((e) => e.event), runIds };
      });
      if (result === 'unknown_app') return reply.status(404).send(apiErrorBody('not_found', 'The integration does not support webhooks'));
      if (result === 'unauthorized') {
        ctx.log.warn({ slug, ip: req.ip }, 'webhook signature rejected');
        return reply.status(401).send(apiErrorBody('invalid_signature', 'Invalid webhook signature, or the address has no ?org=<organization ID>'));
      }
      if (result === 'invalid_body') return reply.status(400).send(apiErrorBody('bad_request', 'The webhook body is not valid for this integration'));
      if (result === 'duplicate') return reply.status(202).send({ accepted: 0, events: [], runIds: [], duplicate: true });
      return reply.status(202).send(result.delivered);
    },
  );
}
