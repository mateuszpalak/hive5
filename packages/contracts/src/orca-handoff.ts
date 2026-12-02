import { z } from 'zod';
import type { Id, IsoDate, Task } from './domain.ts';

/**
 * PLQ-546 (D54, docs/HIVE5-CORE.md §17.9): a person hands a Hive5 task over to Orca ("Open in
 * Orca"): the device creates an Orca worktree with an agent and a prompt (and the Linear issue when
 * the task has one). The agent runs **outside Hive5 billing**, on the person's own accounts in
 * Orca. When it is `done`, its state and transcript come back as **one comment** on the task:
 * untrusted data, shown as text, never as instructions; the task is never closed or moved.
 */

/** the comment's `metadata.source` (with `untrusted: true`, `orcaHandoffId`) */
export const ORCA_HANDOFF_COMMENT_SOURCE = 'orca';
/**
 * `TaskComment.metadata` of a result an external tool reported (PLQ-546: Orca). The web shows it as
 * plain text (never Markdown, links or images) with an "untrusted" label; agent prompts mark it as
 * data. `body` is a plain-text copy for places that read only the body.
 */
export interface UntrustedCommentMetadata {
  untrusted: true;
  /** who reported it (`Orca`) */
  author: string;
  source: string;
  state?: string;
  agent?: string;
  transcript?: { role: 'user' | 'assistant'; text: string }[];
  truncated?: boolean;
}

/** the comment's metadata when it is an untrusted tool result, else null */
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

/** an Orca agent id (`claude`, `codex` …) */
export const ORCA_AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
/** an Orca repository id */
export const ORCA_REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** a Linear issue key (`PLQ-546`) */
export const LINEAR_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,6}$/;
export const ORCA_HANDOFF_MAX_PROMPT = 8000;
/** what the comment keeps of the transcript (characters) */
export const ORCA_HANDOFF_MAX_TRANSCRIPT = 20_000;

/**
 * open: waiting for the agent to finish; returned: its result is a comment on the task;
 * dismissed: the person stopped waiting; expired: nothing came back in time
 */
export type OrcaHandoffStatus = 'open' | 'returned' | 'dismissed' | 'expired';

export interface OrcaHandoff {
  id: Id;
  taskId: Id;
  deviceId: Id;
  deviceName: string | null;
  /** the person who handed the task over */
  userId: Id;
  agent: string;
  repoName: string;
  worktreeName: string | null;
  branch: string | null;
  worktreePath: string;
  linearIssue: string | null;
  status: OrcaHandoffStatus;
  /** the agent's last state as Orca reported it (idle | working | blocked | done | unknown); null = not seen yet */
  agentState: string | null;
  /** the comment the result became */
  commentId: Id | null;
  createdAt: IsoDate;
  returnedAt: IsoDate | null;
}

/** a device the caller can hand a task to (their own, online, with Orca handoff support) */
export interface OrcaHandoffDevice {
  id: Id;
  name: string;
  online: boolean;
  /** the device's hive5-core knows `orca_handoff` */
  supported: boolean;
}

/** `GET /api/runners/orca/handoffs?taskId=` */
export interface OrcaHandoffsResponse {
  /** the `orca` preview feature is on for the caller (off: nothing else is filled) */
  enabled: boolean;
  handoffs: OrcaHandoff[];
  devices: OrcaHandoffDevice[];
  /** what the dialog starts with */
  draft: {
    name: string;
    prompt: string;
    linearIssue: string | null;
    /** the task's repository on GitHub (`owner/name`), to preselect the Orca repository */
    githubRepo: string | null;
  } | null;
}

/** what the device's Orca offers (`GET /api/runners/orca/devices/:id/options`) */
export const orcaHandoffOptionsSchema = z.object({
  repos: z.array(z.object({ id: z.string().regex(ORCA_REPO_ID_RE), name: z.string().max(200), path: z.string().max(1000), remote: z.string().max(200).nullable().optional() })).max(100),
  agents: z.array(z.object({ id: z.string().regex(ORCA_AGENT_ID_RE), name: z.string().max(100), default: z.boolean().optional() })).max(40),
});
export type OrcaHandoffOptions = z.infer<typeof orcaHandoffOptionsSchema>;

/** the device created the worktree (`op: create`) */
export const orcaHandoffCreatedSchema = z.object({
  worktreeId: z.string().min(3).max(1100),
  worktreePath: z.string().max(1000),
  branch: z.string().max(200).nullable().optional(),
  name: z.string().max(200).nullable().optional(),
  paneKey: z.string().max(200).nullable().optional(),
  linearIssue: z.string().max(40).nullable().optional(),
});
export type OrcaHandoffCreated = z.infer<typeof orcaHandoffCreatedSchema>;

/** where the handed-off agent is (`op: status`) */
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

/** `POST /api/runners/orca/handoffs` */
export const createOrcaHandoffBodySchema = z.object({
  taskId: z.string().uuid(),
  deviceId: z.string().uuid(),
  repoId: z.string().regex(ORCA_REPO_ID_RE),
  /** shown in Orca next to the worktree (`repoName`) */
  repoName: z.string().trim().max(200).default(''),
  agent: z.string().regex(ORCA_AGENT_ID_RE),
  prompt: z.string().trim().min(1).max(ORCA_HANDOFF_MAX_PROMPT),
  /** link the task's Linear issue (`--linear-issue`); only the task's own issue is ever sent */
  linkLinear: z.boolean().default(true),
  /** the person confirmed that the agent runs outside Hive5 billing */
  outsideBilling: z.literal(true),
});
export type CreateOrcaHandoffBody = z.input<typeof createOrcaHandoffBodySchema>;

/** A task key's prefix from its project's slug (`payments` → `PAYM`, as in `PAYM-12`). */
export function taskKeyPrefix(projectSlug: string): string {
  const letters = projectSlug.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return letters.slice(0, 4) || 'TASK';
}

/** The Linear issue key a task is linked to (synced from Linear, or a Linear issue link), or null. */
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

/** The default prompt: the task's key, title and description (the person can edit it). */
export function orcaHandoffPrompt(task: Pick<Task, 'title' | 'description'>, key: string): string {
  const parts = [`${key}: ${task.title}`];
  const description = task.description.trim();
  if (description) parts.push('', description);
  return parts.join('\n').slice(0, ORCA_HANDOFF_MAX_PROMPT);
}
