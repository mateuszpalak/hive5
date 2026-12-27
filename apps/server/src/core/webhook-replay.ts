import { createHash } from 'node:crypto';
import type { Id } from '@hive/contracts';
import type { WebhookEvent } from '@hive/plugin-sdk';
import type { Logger } from './logger.ts';
import type { Queryable } from './db.ts';

export const WEBHOOK_RATE_LIMIT = { rateLimit: { max: 300, timeWindow: '1 minute' } } as const;

const REPLAY_WINDOW_HOURS: Readonly<Record<string, number>> = { github: 30 * 24, linear: 30 * 24, sentry: 24 };

export interface SignedDelivery {
  orgId: Id;
  app: string;
  rawBody: string;
}

export const DUPLICATE_DELIVERY = Symbol('duplicate-webhook-delivery');

export async function oncePerDelivery<T>(db: Queryable, delivery: SignedDelivery, process: () => Promise<T>): Promise<T | typeof DUPLICATE_DELIVERY> {
  const { orgId, app, rawBody } = delivery;
  const hours = Object.hasOwn(REPLAY_WINDOW_HOURS, app) ? REPLAY_WINDOW_HOURS[app] : undefined;
  if (hours === undefined) return process();
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  await db`DELETE FROM webhook_deliveries WHERE expires_at < now()`;
  const claimed = await db`
    INSERT INTO webhook_deliveries (org_id, app, body_hash, expires_at)
    VALUES (${orgId}, ${app}, ${bodyHash}, now() + make_interval(hours => ${hours}))
    ON CONFLICT DO NOTHING RETURNING app`;
  if (claimed.length === 0) return DUPLICATE_DELIVERY;
  try {
    return await process();
  } catch (err) {
    await db`DELETE FROM webhook_deliveries WHERE org_id = ${orgId} AND app = ${app} AND body_hash = ${bodyHash}`;
    throw err;
  }
}

export function isJsonObject(body: unknown): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

export async function readWebhookEvents(log: Pick<Logger, 'warn'>, read: () => WebhookEvent[] | Promise<WebhookEvent[]>): Promise<WebhookEvent[] | null> {
  try {
    return await read();
  } catch (err) {
    log.warn({ err }, 'a signed webhook could not be read');
    return null;
  }
}
