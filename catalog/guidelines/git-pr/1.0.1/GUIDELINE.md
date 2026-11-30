# Rules: Git and pull requests

## Branches
- `main` is always deployable and protected (review + green CI required, no force-push).
- Short-lived branches: `<type>/<task-number>-<short-description>`, for example `feat/HIVE-142-csv-export`,
  `fix/HIVE-150-null-in-settings`. They live for days, not weeks.
- Update from `main` with a rebase (for your own branch): no "Merge main into …" merge commits.

## Commits
- **Conventional Commits** format: `<type>(<scope>): <description in the imperative mood>`
  - types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, `revert`;
  - a contract-breaking change: `feat(api)!: …` + a `BREAKING CHANGE:` section in the body.
- Title ≤ 72 characters, no full stop. Body: **why** (what the problem was), not only what.
- One logical step per commit; every commit compiles and passes the tests.
- Reference the task in the footer: `Refs: HIVE-142` / `Fixes: HIVE-150`.
- Agent commits have a `Co-Authored-By:` footer naming the agent and the person on whose behalf it acted.

```text
fix(tasks): keep the last message when creating a task from a thread

The transcript was built from a cursor that excluded the last element, so
tasks from threads lost the reply that usually contains the decision.

Fixes: HIVE-150
```

## Pull requests
- Small and focused: aim for ≤ 400 lines of logic changes. Refactoring and behaviour changes in separate PRs.
- Title like a commit (Conventional Commits). Description following the template:

```markdown
## What and why
## How it was tested
<commands and result, screenshots for UI (light and dark theme, phone)>
## Risks and rollback plan
## Task / PRD
```

- Draft until it is ready for review; the author reviews the diff themselves before asking for a review.
- Review within 1 working day. Remarks prefixed with `[blocker] / [major] / [minor] / [nit] /
  [question]`; the author answers each one (fixed / discussion) and resolves the threads after the fix.
- Merge: **squash** with the PR title (the `main` history = the list of changes), after green CI and ≥ 1 approval
  (2 for changes in auth, payments, data migrations).
- After the merge the branch is deleted; the author deploys and watches the metrics/Sentry.

## Prohibited
- Secrets, `.env` files, personal data, large binaries in the repository.
- `git push --force` to shared branches (to your own: only `--force-with-lease`).
- "fix", "wip", "corrections" commits in the `main` history.
