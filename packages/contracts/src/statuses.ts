import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * F11 — text statuses.
 *
 * People: `User.statusEmoji / statusText / statusExpiresAt` (Ustawienia → profil). A status with an
 * expiry disappears by itself: the server masks expired statuses when reading users, clients hide
 * them with `activeStatus` (no sweep needed).
 *
 * Agents: the hive tool `set_status` gives an agent a one-line status („🔍 Przeglądam PR #42”)
 * shown next to it everywhere. Without an expiry it lasts only while the run that set it runs —
 * the run's end clears it. With an expiry it stays until then (or until replaced).
 */

export const MAX_STATUS_TEXT = 100;
/** agent status lines are shorter: they sit next to a name in narrow rows */
export const MAX_AGENT_STATUS_TEXT = 80;
/** a person's status may last up to a year; an agent's up to a week */
export const MAX_STATUS_EXPIRY_MS = 366 * 24 * 60 * 60 * 1000;
export const MAX_AGENT_STATUS_EXPIRY_MINUTES = 7 * 24 * 60;

export interface AgentStatusLine {
  emoji: string | null;
  text: string;
  /** null = until the run that set it ends */
  expiresAt: IsoDate | null;
  setAt: IsoDate;
  /** the run that set it (cleared when that run ends, unless `expiresAt` is set) */
  runId: Id | null;
}

/** fields shared by a person's status and an agent's status line */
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

/** The status still in force — null when there is none or it expired. */
export function activeStatus(s: StatusParts | null | undefined, now: Date = new Date()): { emoji: string | null; text: string; expiresAt: IsoDate | null } | null {
  if (!s) return null;
  const emoji = s.statusEmoji || null;
  const text = (s.statusText ?? '').trim();
  if (!emoji && !text) return null;
  if (statusExpired(s.statusExpiresAt, now)) return null;
  return { emoji, text, expiresAt: s.statusExpiresAt ?? null };
}

/** An agent's status line still in force. */
export function activeAgentStatus(line: AgentStatusLine | null | undefined, now: Date = new Date()): AgentStatusLine | null {
  if (!line || (!line.emoji && !line.text.trim())) return null;
  return statusExpired(line.expiresAt, now) ? null : line;
}

/** expiry value of the PATCH body: an ISO time in the future (within a year), or null = never */
export const statusExpiresAtSchema = z
  .string()
  .datetime({ offset: true })
  .refine((s) => {
    const t = new Date(s).getTime();
    return t > Date.now() - 60_000 && t < Date.now() + MAX_STATUS_EXPIRY_MS;
  }, 'Wybierz czas w przyszłości (najwyżej rok od dziś)')
  .nullable();

// ---- U5: what other agents already asked a person ------------------------------------------------

export type OpenQuestionKind = 'choice' | 'approval' | 'message';

/** A question an agent asked a person recently (hive tool `list_open_questions`, run prompt). */
export interface OpenQuestion {
  kind: OpenQuestionKind;
  agentId: Id;
  agentName: string;
  question: string;
  askedAt: IsoDate;
  answered: boolean;
  /** short summary of the answer / decision (null while unanswered) */
  answer: string | null;
  answeredAt: IsoDate | null;
  /** where it was asked: channel name („#produkt”, „wiadomość prywatna”) — never another DM's content */
  where: string | null;
  channelId: Id | null;
  /** asked in a DM or a private channel (null = no conversation, e.g. a manual run's approval) */
  private: boolean | null;
}

export const OPEN_QUESTIONS_WINDOW_DAYS = 7;
/** answered questions stay in the list this long (unanswered ones for the whole window) */
export const OPEN_QUESTIONS_ANSWERED_DAYS = 2;
