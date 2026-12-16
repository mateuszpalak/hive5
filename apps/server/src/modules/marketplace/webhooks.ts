import { Readable } from 'node:stream';
import { z } from 'zod';
import { slugSchema, type WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError, sm, parseRequest } from '../../sdk.ts';
import type { MarketplaceServiceImpl } from './service.ts';

const MAX_BODY = 5 * 1024 * 1024;
const rawBodies = new WeakMap<object, string>();

export function registerWebhooks(ctx: ModuleContext, service: MarketplaceServiceImpl): void {
  ctx.rootApp.post(
    '/webhooks/:app/:orgId',
    {
      bodyLimit: MAX_BODY,
      preParsing: async (req, _reply, payload) => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of payload) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
          size += buf.length;
          if (size > MAX_BODY) throw new HttpError(413, 'payload_too_large', sm('webhookTooLarge'));
          chunks.push(buf);
        }
        const raw = Buffer.concat(chunks);
        rawBodies.set(req.raw, raw.toString('utf8'));
        return Readable.from([raw]);
      },
    },
    async (req, reply) => {
      const { app: slug, orgId } = parseRequest(z.object({ app: slugSchema, orgId: z.string().uuid() }), req.params);
      let handle;
      try {
        handle = await service.getAppContext({ orgId, slug });
      } catch (err) {
        if (err instanceof HttpError) throw new HttpError(404, 'not_found', sm('webhookNotActiveOrganization', { slug }));
        throw err;
      }
      const { plugin, context } = handle;
      if (!plugin.webhook) throw new HttpError(404, 'not_found', sm('appDoesNotSupportWebhooks', { slug }));
      const request: WebhookRequest = {
        headers: req.headers,
        rawBody: rawBodies.get(req.raw) ?? '',
        body: req.body,
        query: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)])),
      };
      if (!(await plugin.webhook.verify(context, request))) throw new HttpError(401, 'invalid_signature', sm('invalidWebhookSignature'));
      const events = await plugin.webhook.handle(context, request);
      for (const e of events) await context.emit(e.event, e.payload);
      ctx.log.info({ app: slug, orgId, events: events.map((e) => e.event) }, 'webhook received');
      return reply.code(202).send({ received: events.length });
    },
  );
}
