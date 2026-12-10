import { createHash } from 'node:crypto';
import type { AppContext, AppPlugin, WebhookEvent } from '@hive/plugin-sdk';


type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export interface ActionCheck<S> {
  check(ctx: AppContext<S>, input: Record<string, unknown>, idempotencyKey: string): Promise<ActionCheckResult>;
}

export interface PollInput {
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
  events: string[];
  defaultIntervalSeconds: number;
  poll(ctx: AppContext<S>, input: PollInput): Promise<PollResult>;
}

export type ReliableAppPlugin<S> = AppPlugin<S> & {
  actionChecks: Record<string, ActionCheck<S>>;
  pollers: Record<string, AppPoller<S>>;
};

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

export function shortRef(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 12);
}
