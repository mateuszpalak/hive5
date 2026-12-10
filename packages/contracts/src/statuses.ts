import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export const MAX_STATUS_TEXT = 100;
export const MAX_AGENT_STATUS_TEXT = 80;
export const MAX_STATUS_EXPIRY_MS = 366 * 24 * 60 * 60 * 1000;
export const MAX_AGENT_STATUS_EXPIRY_MINUTES = 7 * 24 * 60;

export interface AgentStatusLine {
  emoji: string | null;
  text: string;
  expiresAt: IsoDate | null;
  setAt: IsoDate;
  runId: Id | null;
}

export interface StatusParts {
  statusEmoji?: string | null | undefined;
  statusText?: string | null | undefined;
  statusExpiresAt?: IsoDate | null | undefined;
}

export function statusExpired(expiresAt: IsoDate | null | undefined, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  return Number.isFinite(t) && t <= now.getTime();
}

export function activeStatus(s: StatusParts | null | undefined, now: Date = new Date()): { emoji: string | null; text: string; expiresAt: IsoDate | null } | null {
  if (!s) return null;
  const emoji = s.statusEmoji || null;
  const text = (s.statusText ?? '').trim();
  if (!emoji && !text) return null;
  if (statusExpired(s.statusExpiresAt, now)) return null;
  return { emoji, text, expiresAt: s.statusExpiresAt ?? null };
}

export function activeAgentStatus(line: AgentStatusLine | null | undefined, now: Date = new Date()): AgentStatusLine | null {
  if (!line || (!line.emoji && !line.text.trim())) return null;
  return statusExpired(line.expiresAt, now) ? null : line;
}

export const statusExpiresAtSchema = z
  .string()
  .datetime({ offset: true })
  .refine((s) => {
    const t = new Date(s).getTime();
    return t > Date.now() - 60_000 && t < Date.now() + MAX_STATUS_EXPIRY_MS;
  }, 'Pick a time in the future (at most a year from today)')
  .nullable();

export type OpenQuestionKind = 'choice' | 'approval' | 'message';

export interface OpenQuestion {
  kind: OpenQuestionKind;
  agentId: Id;
  agentName: string;
  question: string;
  askedAt: IsoDate;
  answered: boolean;
  answer: string | null;
  answeredAt: IsoDate | null;
  where: string | null;
  channelId: Id | null;
  private: boolean | null;
}

export const OPEN_QUESTIONS_WINDOW_DAYS = 7;
export const OPEN_QUESTIONS_ANSWERED_DAYS = 2;
