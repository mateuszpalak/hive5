import { Readable } from 'node:stream';
import { z } from 'zod';
import { slugSchema, type WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, DUPLICATE_DELIVERY, HttpError, isJsonObject, oncePerDelivery, readWebhookEvents, sm, parseRequest, WEBHOOK_RATE_LIMIT } from '../../sdk.ts';
import type { MarketplaceServiceImpl } from './service.ts';

const MAX_BODY = 5 * 1024 * 1024;
const rawBodies = new WeakMap<object, string>();

export function registerWebhooks(ctx: ModuleContext, service: MarketplaceServiceImpl): void {
  ctx.rootApp.post(
    '/webhooks/:app/:orgId',
    {
      config: WEBHOOK_RATE_LIMIT,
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
      const handle = await service.getAppContext({ orgId, slug }).catch((err: unknown) => {
        if (err instanceof HttpError) return null;
        throw err;
      });
      const rejected = () => new HttpError(401, 'invalid_signature', sm('invalidWebhookSignature'));
      if (!handle?.plugin.webhook) throw rejected();
      const { context } = handle;
      const { webhook } = handle.plugin;
      const request: WebhookRequest = {
        headers: req.headers,
        rawBody: rawBodies.get(req.raw) ?? '',
        body: req.body,
        query: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)])),
      };
      if (!(await webhook.verify(context, request))) throw rejected();
      if (!isJsonObject(request.body)) throw badRequest(sm('webhookBodyInvalid'));
      const events = await oncePerDelivery(ctx.db, { orgId, app: slug, rawBody: request.rawBody }, async () => {
        const read = await readWebhookEvents(ctx.log, () => webhook.handle(context, request));
        if (!read) throw badRequest(sm('webhookBodyInvalid'));
        for (const e of read) await context.emit(e.event, e.payload);
        return read;
      });
      if (events === DUPLICATE_DELIVERY) return reply.code(202).send({ received: 0, duplicate: true });
      ctx.log.info({ app: slug, orgId, events: events.map((e) => e.event) }, 'webhook received');
      return reply.code(202).send({ received: events.length });
    },
  );
}
