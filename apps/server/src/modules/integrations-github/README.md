# Server module: `integrations-github`

The Hive5 side of the `github` app plugin (D36, D97): which project and repository a GitHub event
belongs to, CI checks for workflow gates and the repository access agents and the code index use.
The plugin itself (webhooks, polls, tools, actions) stays a generic app of the apps module (D100).

An optional module (D86): an org admin or owner switches it off in Settings → Features; no row in
`org_modules` means on, so every org keeps what it had. While it is off in an org, GitHub events
get no project or repository from Hive5 (a plugin-given `repoId` is still dropped), `github.access`
answers `{ repo: null, token: null }` and `github.ciChecks` answers `configured: false`. Nothing
is deleted. It has no tables and no migrations; the GitHub name of a repository stays in
`project_repos.github_repo` (core, f1).

## Files

| file | what |
|---|---|
| `index.ts` | manifest (`optional: true`), provides the `github` service, registers the project mapping with apps in `onReady` |
| `service.ts` | `github.access(orgId, projectId)` (repository and token for clones, pushes and the code index) and `github.ciChecks(orgId, query)` |
| `repo-reader.ts` | default branch and its protection, file list and single files of a project repository (D187) |
| `ci-checks.ts` | GitHub check runs and commit statuses of a commit or a PR head, merged by name (PLQ-457) |
| `pull-request.ts` | state, merge and close time of a pull request, and whether it comes from a fork (PLQ-918) |
| `client.ts` | GitHub API client with the org's token, shared by everything below that reads GitHub; a refused answer is a `GithubResponseError` |
| `pull-reads.ts` | `github.pulls`: a pull request, a reviewer's write access, a review with its comments, failed checks with the end of their logs (PLQ-908, D184) |
| `merges.ts` | `github.merges`: what a person sees before a merge, open pull requests of a branch, and the merge itself (PLQ-909, D188) |
| `failed-log.ts` | the last part of a job log, without what looks like a secret |
| `mapping.ts` | the `github` project mapping: derived `repos` (project repositories with a GitHub name, primary first) and the project and repository of a payload's `repo` |

## Service (`ctx.services.github`)

- `access(orgId, projectId)` → `{ repo, token }`: the old explicit `repos` row, else the primary
  repository's GitHub name, else `projects.settings.githubRepo`; the token of the enabled GitHub app.
- `pullRequest(orgId, { repo, number })`: `null` without an enabled GitHub app; an API error throws.
- `ciChecks(orgId, { repo?, ref?, pullNumber?, projectId?, repoId? })`: `configured: false` without an
  enabled GitHub app. Without `repo`, a project repository `repoId` (it must be in the org and, with
  `projectId`, in that project) names the GitHub repository, then the project's, then `defaultRepo`. With `withTree` it first resolves
  the ref to one commit and also returns its `treeSha`, so a caller can tell which files the checks ran on (D185).
- `pulls`: reads for the automatic pull request fixes. They throw when GitHub does not answer, so a caller never takes an
  error for "no". The token needs read access to Actions, Checks, Commit statuses, Contents, Metadata and Pull requests. A job
  log is downloaded from the redirect target without the token.
- `merges`: only the workflows module calls it (D188, checked by `workflows/merge/merge.test.ts`). `merge` sends the exact
  head commit and answers `merged`, `refused` or `unknown` (no clear answer: read the pull request again). It needs *Contents* and *Pull
  requests* write; GitHub shows the merge settings of a repository only to a token that can write contents, so their absence
  reads as `tokenCanWrite: false`. GitHub's refusal is passed on without anything that looks like a secret.
- `defaultBranchHead(orgId, repoId)`, `listFiles(orgId, repoId, commit)`, `readBlob(orgId, repoId, sha)`:
  only for a repository of the org with a GitHub name. They answer `{ ok: false, reason }`
  (`not_connected`, `no_access`, `no_branch`, `failed`) instead of throwing. `protected` is `null` when
  GitHub does not let the token read the rules. The caller bounds how many files it reads.

## Payload mapping

A payload's GitHub `repo` names the repositories with that GitHub name in live projects (primary
first, then the oldest project). A plugin-given `projectId` is kept and only a repository of that
project fills `repoId`.
