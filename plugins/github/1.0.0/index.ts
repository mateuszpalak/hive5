import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { defineAppPlugin, defineTool, type ActionDefinition, type AppContext, type AppPlugin, type SettingsField, type ToolDefinition, type WebhookRequest } from '@hive/plugin-sdk';
import { GitHubClient, type Json } from './client.ts';

type JsonObject = { [key: string]: Json };

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const repoSchema = z.string().trim().regex(REPO_RE, 'Repozytorium w formacie owner/repo');

export const settingsSchema = z.object({
  token: z.string().trim().min(1, 'Podaj token GitHub'),
  webhookSecret: z.string().optional().default(''),
  apiUrl: z.union([z.string().trim().url(), z.literal('')]).optional().transform((v) => v || 'https://api.github.com'),
  defaultRepo: z.union([repoSchema, z.literal('')]).optional().default(''),
  /** Hive project → repository mapping */
  repos: z.array(z.object({ projectId: z.string().min(1), repo: repoSchema })).optional().default([]),
});
export type GitHubSettings = z.infer<typeof settingsSchema>;

export const settingsFields: SettingsField[] = [
  { key: 'token', label: 'Token dostępu', type: 'secret', required: true, help: 'Fine-grained PAT albo token GitHub App z uprawnieniami: Pull requests (read/write), Contents (read).', placeholder: 'github_pat_…' },
  { key: 'webhookSecret', label: 'Sekret webhooka', type: 'secret', required: false, help: 'Ten sam sekret wpisz w GitHub → Settings → Webhooks (Content type: application/json, zdarzenia: Pull requests).' },
  { key: 'defaultRepo', label: 'Domyślne repozytorium', type: 'string', required: false, placeholder: 'owner/repo', help: 'Używane, gdy projekt nie ma przypisanego repozytorium.' },
  { key: 'apiUrl', label: 'Adres API', type: 'url', required: false, placeholder: 'https://api.github.com', help: 'Zmień tylko dla GitHub Enterprise Server.' },
];

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

export function resolveRepo(settings: GitHubSettings, input: { repo?: string | undefined; projectId?: string | undefined }): string {
  if (input.repo) {
    if (!REPO_RE.test(input.repo)) throw new Error(`Niepoprawne repozytorium „${input.repo}” (oczekiwano owner/repo)`);
    return input.repo;
  }
  if (input.projectId) {
    const mapped = settings.repos.find((r) => r.projectId === input.projectId);
    if (mapped) return mapped.repo;
  }
  if (settings.defaultRepo) return settings.defaultRepo;
  if (settings.repos.length === 1) return settings.repos[0]!.repo;
  throw new Error('Nie wiadomo, którego repozytorium użyć — podaj „repo” (owner/repo) albo przypisz repozytorium do projektu w ustawieniach integracji');
}

function projectForRepo(settings: GitHubSettings, repo: string): string | null {
  return settings.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.projectId ?? null;
}

/** Verify `X-Hub-Signature-256: sha256=<hex>` (HMAC-SHA256 of the raw body). */
export function verifySignature(secret: string, rawBody: string, header: string | undefined): boolean {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  let given: Buffer;
  try {
    given = Buffer.from(header.slice(7), 'hex');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function header(req: WebhookRequest, name: string): string | undefined {
  const v = req.headers[name] ?? req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

interface GhUser {
  login: string;
}
interface GhPull {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  draft?: boolean;
  merged?: boolean;
  user: GhUser | null;
  head: { ref: string; sha: string };
  base: { ref: string; sha?: string };
  additions?: number;
  deletions?: number;
  changed_files?: number;
  commits?: number;
  mergeable?: boolean | null;
  labels?: { name: string }[];
  requested_reviewers?: GhUser[];
  created_at?: string;
  updated_at?: string;
}

export function summarizePull(pr: GhPull): JsonObject {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    url: pr.html_url,
    state: pr.state,
    draft: pr.draft ?? false,
    merged: pr.merged ?? false,
    author: pr.user?.login ?? null,
    head: pr.head.ref,
    headSha: pr.head.sha,
    base: pr.base.ref,
    additions: pr.additions ?? null,
    deletions: pr.deletions ?? null,
    changedFiles: pr.changed_files ?? null,
    commits: pr.commits ?? null,
    mergeable: pr.mergeable ?? null,
    labels: (pr.labels ?? []).map((l) => l.name),
    requestedReviewers: (pr.requested_reviewers ?? []).map((u) => u.login),
    createdAt: pr.created_at ?? null,
    updatedAt: pr.updated_at ?? null,
  };
}

function client(ctx: AppContext<GitHubSettings>, signal?: AbortSignal): GitHubClient {
  return new GitHubClient({ token: ctx.settings.token, apiUrl: ctx.settings.apiUrl, fetch: ctx.fetch, ...(signal ? { signal } : {}) });
}

const repoInput = z.string().optional().describe('Repozytorium owner/repo (domyślnie repozytorium projektu)');
const numberInput = z.number().int().positive().describe('Numer pull requesta');

const reviewComment = z.object({
  path: z.string().min(1).describe('Ścieżka pliku w repozytorium'),
  line: z.number().int().positive().describe('Numer linii w nowej wersji pliku (lub starej przy side=LEFT)'),
  side: z.enum(['LEFT', 'RIGHT']).optional(),
  startLine: z.number().int().positive().optional().describe('Pierwsza linia komentarza wieloliniowego'),
  body: z.string().min(1),
});


/** Keeps the zod input type of an action (the AppPlugin record erases it). */
function action<I extends z.ZodType>(def: ActionDefinition<GitHubSettings, I>): ActionDefinition<GitHubSettings> {
  return def as unknown as ActionDefinition<GitHubSettings>;
}

// ---------------------------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------------------------

export function createGitHubPlugin(): AppPlugin<GitHubSettings> {
  const tools = (ctx: AppContext<GitHubSettings>): ToolDefinition[] => [
    defineTool({
      name: 'github_get_pr',
      description: 'Pobiera szczegóły pull requesta GitHub (tytuł, opis, autor, gałęzie, statystyki).',
      readOnly: true,
      inputSchema: z.object({ repo: repoInput, number: numberInput }),
      async handler(input, call) {
        const repo = resolveRepo(ctx.settings, { repo: input.repo, projectId: call.projectId });
        const pr = await client(ctx, call.signal).get<GhPull>(`/repos/${repo}/pulls/${input.number}`);
        return { content: { repo, ...summarizePull(pr) } };
      },
    }),
    defineTool({
      name: 'github_get_pr_diff',
      description: 'Pobiera unified diff pull requesta (obcięty do maxChars znaków).',
      readOnly: true,
      inputSchema: z.object({ repo: repoInput, number: numberInput, maxChars: z.number().int().min(1000).max(500_000).optional() }),
      async handler(input, call) {
        const repo = resolveRepo(ctx.settings, { repo: input.repo, projectId: call.projectId });
        const diff = await client(ctx, call.signal).text(`/repos/${repo}/pulls/${input.number}`, 'application/vnd.github.diff');
        const max = input.maxChars ?? 120_000;
        if (diff.length <= max) return { content: diff || '(pusty diff)' };
        return { content: `${diff.slice(0, max)}\n\n[… diff obcięty: pokazano ${max} z ${diff.length} znaków — użyj github_list_files, aby zobaczyć listę plików]` };
      },
    }),
    defineTool({
      name: 'github_list_files',
      description: 'Lista plików zmienionych w pull requeście (status, liczba zmian, opcjonalnie patch).',
      readOnly: true,
      inputSchema: z.object({ repo: repoInput, number: numberInput, includePatch: z.boolean().optional() }),
      async handler(input, call) {
        const repo = resolveRepo(ctx.settings, { repo: input.repo, projectId: call.projectId });
        const { items, truncated } = await client(ctx, call.signal).paginate<{ filename: string; status: string; additions: number; deletions: number; changes: number; patch?: string; previous_filename?: string }>(
          `/repos/${repo}/pulls/${input.number}/files`,
        );
        return {
          content: {
            repo,
            number: input.number,
            truncated,
            files: items.map((f) => ({
              filename: f.filename,
              status: f.status,
              additions: f.additions,
              deletions: f.deletions,
              changes: f.changes,
              ...(f.previous_filename ? { previousFilename: f.previous_filename } : {}),
              ...(input.includePatch && f.patch ? { patch: f.patch.length > 20_000 ? `${f.patch.slice(0, 20_000)}…` : f.patch } : {}),
            })),
          },
        };
      },
    }),
    defineTool({
      name: 'github_comment_pr',
      description: 'Dodaje komentarz (markdown) do pull requesta.',
      inputSchema: z.object({ repo: repoInput, number: numberInput, body: z.string().min(1).max(65_000) }),
      async handler(input, call) {
        const repo = resolveRepo(ctx.settings, { repo: input.repo, projectId: call.projectId });
        const c = await client(ctx, call.signal).post<{ id: number; html_url: string }>(`/repos/${repo}/issues/${input.number}/comments`, { body: input.body });
        return { content: { id: c.id, url: c.html_url } };
      },
    }),
    defineTool({
      name: 'github_create_review',
      description: 'Publikuje review pull requesta: COMMENT, APPROVE lub REQUEST_CHANGES, z opcjonalnymi komentarzami do linii.',
      inputSchema: z.object({
        repo: repoInput,
        number: numberInput,
        event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']).default('COMMENT'),
        body: z.string().max(65_000).default(''),
        comments: z.array(reviewComment).max(100).optional(),
        commitId: z.string().optional().describe('SHA commita, którego dotyczy review (domyślnie najnowszy)'),
      }),
      async handler(input, call) {
        const repo = resolveRepo(ctx.settings, { repo: input.repo, projectId: call.projectId });
        if (input.event !== 'APPROVE' && !input.body && !input.comments?.length) throw new Error('Review wymaga treści albo komentarzy do linii');
        const review = await client(ctx, call.signal).post<{ id: number; html_url: string; state: string }>(`/repos/${repo}/pulls/${input.number}/reviews`, {
          event: input.event,
          ...(input.body ? { body: input.body } : {}),
          ...(input.commitId ? { commit_id: input.commitId } : {}),
          ...(input.comments?.length
            ? {
                comments: input.comments.map((c) => ({
                  path: c.path,
                  line: c.line,
                  body: c.body,
                  ...(c.side ? { side: c.side } : {}),
                  ...(c.startLine ? { start_line: c.startLine, start_side: c.side ?? 'RIGHT' } : {}),
                })),
              }
            : {}),
        });
        return { content: { id: review.id, url: review.html_url, state: review.state } };
      },
    }),
  ];

  return {
    slug: 'github',
    name: 'GitHub',
    settingsSchema: settingsSchema as unknown as z.ZodType<GitHubSettings>,
    settingsFields,

    async testConnection(ctx) {
      const gh = client(ctx);
      let who: string;
      try {
        const user = await gh.get<{ login: string }>('/user');
        who = `jako ${user.login}`;
      } catch {
        await gh.get('/rate_limit'); // installation tokens cannot read /user
        who = 'tokenem aplikacji';
      }
      const repos = [...new Set([ctx.settings.defaultRepo, ...ctx.settings.repos.map((r) => r.repo)].filter(Boolean))];
      const missing: string[] = [];
      for (const repo of repos) {
        try {
          await gh.get(`/repos/${repo}`);
        } catch {
          missing.push(repo);
        }
      }
      if (missing.length) return { ok: false, message: `Połączono ${who}, ale brak dostępu do: ${missing.join(', ')}` };
      return { ok: true, message: `Połączono z GitHub ${who}${repos.length ? ` · repozytoria: ${repos.length}` : ''}` };
    },

    tools,

    actions: {
      'github.comment': action({
        description: 'Komentarz w pull requeście',
        inputSchema: z.object({ repo: z.string().optional(), projectId: z.string().optional(), number: z.coerce.number().int().positive(), body: z.string().min(1).max(65_000) }),
        async run(ctx, input) {
          const repo = resolveRepo(ctx.settings, input);
          const c = await client(ctx).post<{ id: number; html_url: string }>(`/repos/${repo}/issues/${input.number}/comments`, { body: input.body });
          return { repo, commentId: c.id, url: c.html_url };
        },
      }),
      'github.create_pr': action({
        description: 'Utworzenie pull requesta z gałęzi',
        inputSchema: z.object({
          repo: z.string().optional(),
          projectId: z.string().optional(),
          title: z.string().min(1).max(256),
          head: z.string().min(1).describe('gałąź źródłowa'),
          base: z.string().optional().describe('gałąź docelowa (domyślnie domyślna gałąź repozytorium)'),
          body: z.string().max(65_000).optional(),
          draft: z.boolean().optional(),
        }),
        async run(ctx, input) {
          const repo = resolveRepo(ctx.settings, input);
          const gh = client(ctx);
          const base = input.base || (await gh.get<{ default_branch: string }>(`/repos/${repo}`)).default_branch;
          const pr = await gh.post<GhPull>(`/repos/${repo}/pulls`, { title: input.title, head: input.head, base, body: input.body ?? '', draft: input.draft ?? false });
          return { repo, number: pr.number, url: pr.html_url, head: pr.head.ref, base: pr.base.ref };
        },
      }),
    },

    webhook: {
      verify(ctx, req) {
        return verifySignature(ctx.settings.webhookSecret, req.rawBody, header(req, 'x-hub-signature-256'));
      },
      async handle(ctx, req) {
        const event = header(req, 'x-github-event');
        const delivery = header(req, 'x-github-delivery') ?? null;
        const body = (req.body ?? {}) as { action?: string; pull_request?: GhPull; repository?: { full_name: string }; sender?: GhUser };
        if (event !== 'pull_request' || !body.pull_request || !body.repository || !body.action) {
          if (event !== 'ping') ctx.log.debug({ event }, 'ignored GitHub webhook event');
          return [];
        }
        const repo = body.repository.full_name;
        const pr = summarizePull(body.pull_request);
        const projectId = projectForRepo(ctx.settings, repo);
        const payload: JsonObject = {
          action: body.action,
          repo,
          ...(projectId ? { projectId } : {}),
          pr,
          // subset in GitHub's own shape, for templates written against the raw webhook payload
          pull_request: {
            number: body.pull_request.number,
            title: body.pull_request.title,
            body: body.pull_request.body ?? '',
            html_url: body.pull_request.html_url,
            state: body.pull_request.state,
            draft: body.pull_request.draft ?? false,
            merged: body.pull_request.merged ?? false,
            user: { login: body.pull_request.user?.login ?? null },
            head: { ref: body.pull_request.head.ref, sha: body.pull_request.head.sha },
            base: { ref: body.pull_request.base.ref },
          },
          repository: { full_name: repo },
          sender: body.sender?.login ?? null,
          deliveryId: delivery,
          external: { kind: 'github', id: `${repo}#${body.pull_request.number}`, url: body.pull_request.html_url },
          dedupeKey: `github:${repo}#${body.pull_request.number}:${body.action}:${body.pull_request.head.sha}`,
        };
        return [{ event: `pull_request.${body.action}`, payload }];
      },
    },
  };
}

export default defineAppPlugin<GitHubSettings>(() => createGitHubPlugin());
