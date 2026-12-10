import { z } from 'zod';
import { nullableText } from './nullable-text.ts';

export const CLAUDE_CLI_LIST_MAX = 200;
export const CLAUDE_CLI_MESSAGES_MAX = 400;

export const CLAUDE_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const claudeCliSessionSchema = z.object({
  id: z.string().regex(CLAUDE_SESSION_ID_RE),
  title: nullableText(200),
  projectPath: nullableText(1000),
  gitBranch: nullableText(200),
  lastActivityAt: z.string().max(40).nullable(),
  messageCount: z.number().int().nonnegative(),
  entrypoint: nullableText(40),
});
export type ClaudeCliSession = z.infer<typeof claudeCliSessionSchema>;

export const claudeCliMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().max(80_000),
  at: z.string().max(40).nullable(),
});
export type ClaudeCliMessage = z.infer<typeof claudeCliMessageSchema>;

export const claudeCliTranscriptSchema = z.object({
  session: claudeCliSessionSchema,
  messages: z.array(claudeCliMessageSchema).max(CLAUDE_CLI_MESSAGES_MAX),
  truncated: z.boolean(),
});
export type ClaudeCliTranscript = z.infer<typeof claudeCliTranscriptSchema>;

export const claudeCliSessionsResponseSchema = z.looseObject({ deviceId: z.string(), sessions: z.array(claudeCliSessionSchema).max(CLAUDE_CLI_LIST_MAX) });
export type ClaudeCliSessionsResponse = z.infer<typeof claudeCliSessionsResponseSchema>;

export const importClaudeSessionBodySchema = z.object({
  agentId: z.string().uuid(),
});

export const importClaudeSessionResponseSchema = z.looseObject({
  channelId: z.string(),
  conversationId: z.string(),
  imported: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ImportClaudeSessionResponse = z.infer<typeof importClaudeSessionResponseSchema>;
