---
name: incremental-implementation
description: Implementing changes in the repository in small, tested steps according to the plan: work in the task worktree, tests first, clean commits and a pull request ready for review. Use it when you need to write or fix production code.
---

# Incremental implementation

## Before you start
1. Read the task, the technical plan and the acceptance criteria. If there is no plan and the change is
   bigger than a few files, ask for one (`request_approval`) instead of improvising.
2. You work in the task worktree (a separate branch). Check `git status`: you start from a clean state.
3. Run the existing tests and linter to know the starting point. If something already fails,
   note it in the PR description and do not fix it "along the way" without agreement.
4. Read the project rules for the language (guidelines): they take precedence over your habits.

## The loop for every plan step
1. **A failing test**: write a test describing the expected behaviour (from an acceptance criterion).
   Run it and make sure it fails for the right reason.
2. **Minimal implementation**: as much code as needed for the test to pass. Follow the existing
   patterns in the module (naming, error handling, file structure).
3. **Refactor**: remove duplication, improve names; the tests stay green all the time.
4. **Verification**: module tests, typecheck, linter. Only then the next step.
5. **Commit**: one logical step = one commit in the format from the Git & PR rules.

## Rules
- Do not change public contracts without a step in the plan. Backward-compatible changes.
- Do not add dependencies without a justification in the PR description.
- No TODO without a task number, no commented-out code, no debug `console.log`/`print`.
- Handle errors explicitly; user-facing messages through the project's i18n (in the languages its UI supports), technical logs in English.
- Secrets only from configuration/environment variables.
- When you are stuck for > 2 attempts on the same problem, describe what you tried and ask a human.

## Pull request
When all steps are done:
- a title in the Conventional Commits format, a description: **What and why**, **How it was tested**
  (commands + result), **Risks / rollback plan**, a link to the task and PRD, screenshots for UI;
- a checklist of the acceptance criteria, ticking which are met and how it was checked;
- keep the PR as small as possible; if it grew > ~400 lines of logic, propose a split.

## Workflow step result
Summarise: changed files, the test commands run with their result, the PR link, unfinished things.
End with a JSON block:

```json
{ "prUrl": "https://github.com/…/pull/123", "testsPassed": true, "notes": "" }
```

If this is a fix after a review or failed tests, respond to every remark
(fixed / I disagree, because …).
