---
name: review-checklist
description: A systematic review of code changes (pull request, diff, commit). Use it whenever you need to assess the correctness, readability, tests and risk of a change and prepare a comment with an approve / request_changes verdict.
---

# Code review: checklist

The goal of a review is to **catch bugs and risks before they reach production** and to help the author.
It is not to rewrite the code your way. Comment on what has a real impact.

## 1. Understand the context (before you read the diff)

1. Read the PR description, the related task, the acceptance criteria and, if they exist, the PRD/ADR from the project knowledge
   (`search_knowledge`).
2. State the **intent of the change** in one sentence. If you cannot, that is the first comment to the author.
3. Check the size: > 400 changed lines of logic is a signal to ask for a split (do not block if
   it is a migration/generated code).

## 2. Go through the diff in layers

Read in the order: **contracts → logic → tests → the rest**.

### Correctness
- [ ] Does the code do what the description and the acceptance criteria claim? Does it cover the edge cases
      (empty lists, `null`/`undefined`, zero, negative, very large values, Unicode, time zones)?
- [ ] Error handling: are exceptions not swallowed, are the messages understandable, are resources
      released (`finally`, `defer`, `using`)?
- [ ] Concurrency: races, a missing `await`, double execution (retries, webhooks delivered 2×),
      transactions and locks in the DB.
- [ ] Contract changes (API, schemas, events): are they backward compatible? Were all
      consumers updated?
- [ ] Data migrations: reversible or safe during a partial rollout, without long table locks.

### Security (short version: the full procedure is in the `security-review` skill)
- [ ] Input validation at the system boundary, authorization on every access to a resource.
- [ ] No secrets in code and logs, no SQL/command injection, safe file paths.

### Tests
- [ ] Does the new logic have tests that **would fail without this change**?
- [ ] Do the tests check behaviour rather than implementation (no excessive mocking)?
- [ ] Does a bug fix have a regression test?

### Readability and maintenance
- [ ] Names say *what* and *why*; functions do one thing; no dead code and no commented-out blocks.
- [ ] No duplication that is easy to remove; no premature abstractions.
- [ ] Consistency with the project rules (guidelines for the language and Git/PR): quote the specific rule.

### Performance and operations
- [ ] N+1 queries, missing indexes for new filters, loops over large collections in a hot path.
- [ ] Logging and metrics for new error paths; a feature flag for risky changes.

## 3. Write comments that can be acted on

Every comment has a **level** and a **proposal**:

| Prefix | Meaning | Blocks the merge? |
|---|---|---|
| `[blocker]` | a bug, a security gap, data loss, a broken contract | yes |
| `[major]` | missing tests of critical logic, a serious maintenance problem | usually yes |
| `[minor]` | readability, small simplifications | no |
| `[nit]` | style, typos (only when the linter does not catch it) | no |
| `[question]` | you need an explanation | depends on the answer |

An example of a good comment:

> `[blocker]` `src/billing/invoice.ts:88`: `amount * 100` on floating-point numbers gives
> `1999.9999` for `19.99`. I suggest `Math.round(amount * 100)` or keeping amounts in cents
> (`bigint`). Add a test for `19.99`.

Praise concrete good decisions: that is information for the author too.

## 4. Verdict and answer format

- `approve`: no blockers and no majors (minors/nits may remain).
- `request_changes`: there is at least one `[blocker]` or `[major]`.

Build the answer like this:

```markdown
## Summary
<1–3 sentences: what the PR changes and the overall assessment>

## Remarks
- [blocker] file:line: problem → proposal
- [minor] …

## What is good
- …
```

End the answer with a JSON block (the workflow engine reads the `verdict` and `securityRisk` fields from it):

```json
{ "verdict": "approve", "blockers": 0, "majors": 0, "securityRisk": false }
```
