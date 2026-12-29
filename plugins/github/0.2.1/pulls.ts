import { z } from 'zod';
import type { AppContext } from '@hive/plugin-sdk';
import { GitHubClient, type Json } from './client.ts';
import type { GhPull } from './schemas.ts';

export type JsonObject = { [key: string]: Json };

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const validRepo = (repo: string): boolean => REPO_RE.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');
const repoSchema = z.string().trim().refine(validRepo, 'Repository in the owner/repo format');

export const settingsSchema = z.object({
  token: z.string().trim().min(1, 'Enter the GitHub token'),
  webhookSecret: z.string().optional().default(''),
  apiUrl: z.union([z.string().trim().url(), z.literal('')]).optional().transform((v) => v || 'https://api.github.com'),
  defaultRepo: z.union([repoSchema, z.literal('')]).optional().default(''),
  repos: z.array(z.object({ projectId: z.string().min(1), repo: repoSchema })).optional().default([]),
});
export type GitHubSettings = z.infer<typeof settingsSchema>;

export type GitHubContext = AppContext<GitHubSettings>;

export function projectForRepo(settings: GitHubSettings, repo: string): string | null {
  return settings.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase())?.projectId ?? null;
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
    headRepo: pr.head.repo?.full_name ?? null,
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

export function client(ctx: GitHubContext, signal?: AbortSignal): GitHubClient {
  return new GitHubClient({ token: ctx.settings.token, apiUrl: ctx.settings.apiUrl, fetch: ctx.fetch, ...(signal ? { signal } : {}) });
}
