import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { Task } from './tasks.ts';

export const ORCA_HANDOFF_COMMENT_SOURCE = 'orca';
export interface UntrustedCommentMetadata {
  untrusted: true;
  author: string;
  source: string;
  state?: string;
  agent?: string;
  transcript?: { role: 'user' | 'assistant'; text: string }[];
  truncated?: boolean;
}

export function untrustedCommentMetadata(metadata: Record<string, unknown>): UntrustedCommentMetadata | null {
  if (metadata['untrusted'] !== true || typeof metadata['author'] !== 'string') return null;
  const transcript = Array.isArray(metadata['transcript'])
    ? (metadata['transcript'] as unknown[]).flatMap((e) => {
        if (!e || typeof e !== 'object') return [];
        const { role, text } = e as Record<string, unknown>;
        return (role === 'user' || role === 'assistant') && typeof text === 'string' ? [{ role, text } as const] : [];
      })
    : undefined;
  return {
    untrusted: true,
    author: metadata['author'],
    source: typeof metadata['source'] === 'string' ? metadata['source'] : '',
    ...(typeof metadata['state'] === 'string' ? { state: metadata['state'] } : {}),
    ...(typeof metadata['agent'] === 'string' ? { agent: metadata['agent'] } : {}),
    ...(transcript ? { transcript } : {}),
    ...(metadata['truncated'] === true ? { truncated: true } : {}),
  };
}

export const ORCA_AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const ORCA_REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const LINEAR_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,6}$/;
export const ORCA_HANDOFF_MAX_PROMPT = 8000;
export const ORCA_HANDOFF_MAX_TRANSCRIPT = 20_000;

export type OrcaHandoffStatus = 'open' | 'returned' | 'dismissed' | 'expired';

export interface OrcaHandoff {
  id: Id;
  taskId: Id;
  deviceId: Id;
  deviceName: string | null;
  userId: Id;
  agent: string;
  repoName: string;
  worktreeName: string | null;
  branch: string | null;
  worktreePath: string;
  linearIssue: string | null;
  status: OrcaHandoffStatus;
  agentState: string | null;
  commentId: Id | null;
  createdAt: IsoDate;
  returnedAt: IsoDate | null;
}

export interface OrcaHandoffDevice {
  id: Id;
  name: string;
  online: boolean;
  supported: boolean;
}

export interface OrcaHandoffsResponse {
  enabled: boolean;
  handoffs: OrcaHandoff[];
  devices: OrcaHandoffDevice[];
  draft: {
    name: string;
    prompt: string;
    linearIssue: string | null;
    githubRepo: string | null;
  } | null;
}

export const orcaHandoffOptionsSchema = z.object({
  repos: z.array(z.object({ id: z.string().regex(ORCA_REPO_ID_RE), name: z.string().max(200), path: z.string().max(1000), remote: z.string().max(200).nullable().optional() })).max(100),
  agents: z.array(z.object({ id: z.string().regex(ORCA_AGENT_ID_RE), name: z.string().max(100), default: z.boolean().optional() })).max(40),
});
export type OrcaHandoffOptions = z.infer<typeof orcaHandoffOptionsSchema>;

export const orcaHandoffCreatedSchema = z.object({
  worktreeId: z.string().min(3).max(1100),
  worktreePath: z.string().max(1000),
  branch: z.string().max(200).nullable().optional(),
  name: z.string().max(200).nullable().optional(),
  paneKey: z.string().max(200).nullable().optional(),
  linearIssue: z.string().max(40).nullable().optional(),
});
export type OrcaHandoffCreated = z.infer<typeof orcaHandoffCreatedSchema>;

export const orcaHandoffStateSchema = z.object({
  found: z.boolean(),
  state: z.string().max(20).optional(),
  agent: z.string().max(100).nullable().optional(),
  title: z.string().max(300).nullable().optional(),
  sessionId: z.string().max(100).nullable().optional(),
  transcript: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(20_000) }))
    .max(100)
    .optional(),
  truncated: z.boolean().optional(),
});
export type OrcaHandoffState = z.infer<typeof orcaHandoffStateSchema>;

export const createOrcaHandoffBodySchema = z.object({
  taskId: z.string().uuid(),
  deviceId: z.string().uuid(),
  repoId: z.string().regex(ORCA_REPO_ID_RE),
  repoName: z.string().trim().max(200).default(''),
  agent: z.string().regex(ORCA_AGENT_ID_RE),
  prompt: z.string().trim().min(1).max(ORCA_HANDOFF_MAX_PROMPT),
  linkLinear: z.boolean().default(true),
  outsideBilling: z.literal(true),
});
export type CreateOrcaHandoffBody = z.input<typeof createOrcaHandoffBodySchema>;

export function taskKeyPrefix(projectSlug: string): string {
  const letters = projectSlug.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return letters.slice(0, 4) || 'TASK';
}

export function linearIssueOfTask(task: Pick<Task, 'source' | 'context' | 'links'>): string | null {
  const linear = task.context['linear'];
  const identifier = linear && typeof linear === 'object' && !Array.isArray(linear) ? (linear as Record<string, unknown>)['identifier'] : undefined;
  if (task.source.kind === 'linear' && typeof identifier === 'string' && LINEAR_ISSUE_KEY_RE.test(identifier)) return identifier;
  const urls = [task.source.kind === 'linear' ? task.source.url : undefined, ...task.links.map((l) => (l.kind === 'url' ? l.url : undefined))];
  for (const url of urls) {
    const m = url ? /^https:\/\/linear\.app\/[^/]+\/issue\/([A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,6})(?:[/?#]|$)/.exec(url) : null;
    if (m?.[1]) return m[1];
  }
  return null;
}

export function orcaHandoffPrompt(task: Pick<Task, 'title' | 'description'>, key: string): string {
  const parts = [`${key}: ${task.title}`];
  const description = task.description.trim();
  if (description) parts.push('', description);
  return parts.join('\n').slice(0, ORCA_HANDOFF_MAX_PROMPT);
}
