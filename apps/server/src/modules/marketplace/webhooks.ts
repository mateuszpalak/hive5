import { Readable } from 'node:stream';
import { z } from 'zod';
import { slugSchema, type WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError } from '../../sdk.ts';
import type { MarketplaceServiceImpl } from './service.ts';

const MAX_BODY = 5 * 1024 * 1024;
const rawBodies = new WeakMap<object, string>();

/**
 * `POST /webhooks/<app>/<orgId>` — entry point for integration webhooks (GitHub, Sentry, Linear …).
 * Configure the external system to send `application/json`. The installed app plugin verifies
 * the signature over the raw body and turns the request into events, which are fed to
 * automations (`kind: webhook, source: <app>`) and the internal bus (`integration.event`).
 * No session auth — the plugin's `verify` is the authentication.
 */
export function registerWebhooks(ctx: ModuleContext, service: MarketplaceServiceImpl): void {
  ctx.rootApp.post(
    '/webhooks/:app/:orgId',
    {
      bodyLimit: MAX_BODY,
      // keep the exact bytes for signature verification, then let the JSON parser run as usual
      preParsing: async (req, _reply, payload) => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of payload) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
          size += buf.length;
          if (size > MAX_BODY) throw new HttpError(413, 'payload_too_large', 'The webhook is too large');
          chunks.push(buf);
        }
        const raw = Buffer.concat(chunks);
        rawBodies.set(req.raw, raw.toString('utf8'));
        return Readable.from([raw]);
      },
    },
    async (req, reply) => {
      const { app: slug, orgId } = z.object({ app: slugSchema, orgId: z.string().uuid() }).parse(req.params);
      let handle;
      try {
        handle = await service.getAppContext({ orgId, slug });
      } catch (err) {
        if (err instanceof HttpError) throw new HttpError(404, 'not_found', `Webhook "${slug}" is not active in this organization`);
        throw err;
      }
      const { plugin, context } = handle;
      if (!plugin.webhook) throw new HttpError(404, 'not_found', `App "${slug}" does not support webhooks`);
      const request: WebhookRequest = {
        headers: req.headers,
        rawBody: rawBodies.get(req.raw) ?? '',
        body: req.body,
        query: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)])),
      };
      if (!(await plugin.webhook.verify(context, request))) throw new HttpError(401, 'invalid_signature', 'Invalid webhook signature');
      const events = await plugin.webhook.handle(context, request);
      for (const e of events) await context.emit(e.event, e.payload);
      ctx.log.info({ app: slug, orgId, events: events.map((e) => e.event) }, 'webhook received');
      return reply.code(202).send({ received: events.length });
    },
  );
}
