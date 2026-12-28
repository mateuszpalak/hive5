# Server module: `readiness`

What helps or gets in the way of agents in a repository (PLQ-919, D187). A report has seven checks,
each `ok`, `problem` or `unknown`; whatever was not read is `unknown`, never a problem.

| file | what |
|---|---|
| `routes.ts` | `GET /api/readiness/projects/:projectId` (member), `POST …/repos/:repoId/check` (admin, 30 per minute), `POST …/repos/:repoId/tasks` (member) |
| `check.ts` | one report: files, the project environment (`runners.environmentTrial`) and GitHub |
| `repo-files.ts` | opens a repository: a server folder allowed by `HIVE_REPO_ROOTS` through git, or GitHub through the `github` service; `READ_LIMITS` |
| `file-checks.ts` | the checks that need only paths and a few project files |
| `repo.ts` | `readiness_reports` (migration 900), the last ten per repository |

- Repository content is untrusted: nothing runs, git gets hardened arguments and no network, at most
  50 000 paths and 16 project files of up to 256 KB are read. Only paths and script names are stored.
- "Fix it" uses `tasks.createTaskDeduped` with the key `readiness:<repoId>:<check>`: while that task is
  open, there is no second one. The task has no assignee and starts no workflow.
- Known gaps: files on hosts other than GitHub and in folders that only a device has are not checked;
  Rust unit tests inside source files are not recognized.
