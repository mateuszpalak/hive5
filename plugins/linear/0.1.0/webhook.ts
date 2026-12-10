import { createHmac, timingSafeEqual } from 'node:crypto';
import type { JsonObject } from '@hive/contracts';
import type { WebhookRequest } from '@hive/plugin-sdk';
import type { LinearIssueSnapshot, LinearState, ParsedLinearWebhook } from './types.ts';

/** Max age of a webhook delivery (Linear sends `webhookTimestamp` in ms). */
export const WEBHOOK_TOLERANCE_MS = 5 * 60_000;

function header(req: WebhookRequest, name: string): string | null {
  const v = req.headers[name] ?? req.headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0] ?? null;
  return typeof v === 'string' ? v : null;
}

export function signBody(secret: string, rawBody: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

/**
 * Linear signs every delivery: `Linear-Signature: hex(HMAC-SHA256(secret, rawBody))`.
 * Rejects missing/invalid signatures and stale deliveries (replay protection).
 */
export function verifyLinearSignature(secret: string, req: WebhookRequest, now = Date.now()): boolean {
  if (!secret) return false;
  const signature = header(req, 'linear-signature');
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature.trim())) return false;
  const expected = Buffer.from(signBody(secret, req.rawBody), 'hex');
  const actual = Buffer.from(signature.trim().toLowerCase(), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  const body = (req.body && typeof req.body === 'object' ? req.body : safeParse(req.rawBody)) as { webhookTimestamp?: unknown } | null;
  const ts = typeof body?.webhookTimestamp === 'number' ? body.webhookTimestamp : null;
  if (ts !== null && Math.abs(now - ts) > WEBHOOK_TOLERANCE_MS) return false;
  return true;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const VERB: Record<string, string> = { create: 'created', update: 'updated', remove: 'removed' };

export function parseLinearWebhook(body: unknown): ParsedLinearWebhook | null {
  const b = (typeof body === 'string' ? safeParse(body) : body) as Record<string, unknown> | null;
  if (!b || typeof b !== 'object') return null;
  const action = typeof b['action'] === 'string' ? b['action'] : null;
  const type = typeof b['type'] === 'string' ? b['type'] : null;
  const data = b['data'];
  if (!action || !type || !data || typeof data !== 'object' || Array.isArray(data)) return null;
  const verb = VERB[action] ?? action;
  return {
    action,
    type,
    data: data as JsonObject,
    url: typeof b['url'] === 'string' ? b['url'] : null,
    event: `${type.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()}.${verb}`,
    webhookTimestamp: typeof b['webhookTimestamp'] === 'number' ? b['webhookTimestamp'] : null,
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Best-effort issue snapshot from an Issue webhook payload (used when the API cannot be reached). */
export function issueFromWebhook(parsed: ParsedLinearWebhook): LinearIssueSnapshot | null {
  if (parsed.type !== 'Issue') return null;
  const d = parsed.data as Record<string, unknown>;
  const id = str(d['id']);
  const identifier = str(d['identifier']) ?? (str(obj(d['team'])?.['key']) && typeof d['number'] === 'number' ? `${str(obj(d['team'])!['key'])}-${d['number']}` : null);
  if (!id || !identifier) return null;
  const state = obj(d['state']);
  const team = obj(d['team']);
  const project = obj(d['project']);
  const assignee = obj(d['assignee']);
  const labels = Array.isArray(d['labels']) ? (d['labels'] as unknown[]).map((l) => str(obj(l)?.['name'])).filter((n): n is string => !!n) : [];
  return {
    id,
    identifier,
    title: str(d['title']) ?? identifier,
    description: str(d['description']) ?? '',
    priority: typeof d['priority'] === 'number' ? d['priority'] : 0,
    url: str(d['url']) ?? parsed.url ?? '',
    createdAt: str(d['createdAt']),
    updatedAt: str(d['updatedAt']),
    archivedAt: str(d['archivedAt']),
    dueDate: str(d['dueDate']),
    state: state && str(state['id']) ? ({ id: str(state['id'])!, name: str(state['name']) ?? '', type: str(state['type']) ?? 'backlog', color: str(state['color']) } as LinearState) : null,
    team: team && str(team['id']) ? { id: str(team['id'])!, key: str(team['key']) ?? '', name: str(team['name']) ?? '' } : null,
    project: project && str(project['id']) ? { id: str(project['id'])!, name: str(project['name']) ?? '' } : null,
    labels,
    assignee: assignee && str(assignee['id']) ? { id: str(assignee['id'])!, name: str(assignee['name']) ?? '', email: str(assignee['email']) } : null,
  };
}
