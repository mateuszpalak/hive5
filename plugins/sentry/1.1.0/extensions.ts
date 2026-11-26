import { createHash } from 'node:crypto';
import type { AppContext, AppPlugin, WebhookEvent } from '@hive/plugin-sdk';


/**
 * Reliability extensions of the app plugin contract (local shim until `@hive/plugin-sdk` has them;
 * the Hive server duck-types `actionChecks` and `pollers`).
 *
 * - `actionChecks[action].check` answers "did the action attempt with this idempotency key
 *   already happen?" after a crash: `found` (with the action's output), `not_found` (provably not
 *   executed — or safe to repeat) or `unknown` (a person has to check).
 * - `pollers[id].poll` pulls new items when the integration cannot receive webhooks (no public
 *   URL). Events have the same names and payloads (incl. `dedupeKey`) as webhook deliveries.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export interface ActionCheck<S> {
  check(ctx: AppContext<S>, input: Record<string, unknown>, idempotencyKey: string): Promise<ActionCheckResult>;
}

export interface PollInput {
  /** opaque cursor returned by the previous poll; null = first poll (establish a baseline, emit nothing) */
  cursor: string | null;
  params: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface PollResult {
  events: WebhookEvent[];
  cursor: string | null;
}

export interface AppPoller<S> {
  description: string;
  /** event names this poller emits (same as the webhook events) */
  events: string[];
  defaultIntervalSeconds: number;
  poll(ctx: AppContext<S>, input: PollInput): Promise<PollResult>;
}

export type ReliableAppPlugin<S> = AppPlugin<S> & {
  actionChecks: Record<string, ActionCheck<S>>;
  pollers: Record<string, AppPoller<S>>;
};

/** Hidden marker appended to bodies GitHub renders as markdown (HTML comments are not shown). */
export function hiddenMarker(idempotencyKey: string): string {
  return `<!-- hive:${idempotencyKey} -->`;
}

export function hasMarker(body: string | null | undefined, idempotencyKey: string): boolean {
  return typeof body === 'string' && body.includes(hiddenMarker(idempotencyKey));
}

export function withMarker(body: string, idempotencyKey: string | undefined): string {
  if (!idempotencyKey) return body;
  if (hasMarker(body, idempotencyKey)) return body;
  return `${body.replace(/\s+$/, '')}\n\n${hiddenMarker(idempotencyKey)}`;
}

/** Short stable reference of a key (for places where a marker is visible). */
export function shortRef(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 12);
}
