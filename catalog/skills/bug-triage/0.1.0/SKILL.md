---
name: bug-triage
description: Triage of bug reports (Sentry, user reports, Linear): establishing the impact, severity, duplicates, reproduction and owner, and deciding whether the bug needs a fix now. Use it when a new error or alert appears.
---

# Bug triage

Triage should answer within a few minutes: **how much it hurts, whom, since when and what we do next**.
Do not fix the bug during triage: gather the facts for the person/agent who will fix it.

## 1. Gather the facts
From Sentry (or another source) read:
- the exception type and message, the stack trace (the first frame **in our code**), the version/release,
  the environment;
- the number of events and users, first and last occurrence, the trend (growing after a deploy?);
- tags: browser/OS/device, endpoint, organization/tenant;
- breadcrumbs and the request context (without copying personal data into the task).

## 2. Duplicates and related items
- Search for similar tasks and documents (`search_knowledge`, the task board, Linear).
- Check whether the bug appeared after a specific release/PR (compare `firstSeen` with the deploy
  history and the commits in the files from the stack trace).

## 3. Rate the severity

| Severity | Criteria | Response |
|---|---|---|
| **P0 critical** | data loss/leak, security, a key scenario unavailable for many | immediately, notify the team |
| **P1 high** | a key feature does not work for some users, no workaround | in the current cycle |
| **P2 medium** | the feature works with a workaround or affects few | planned |
| **P3 low** | cosmetics, noise (for example browser extension errors, bots) | backlog or ignore |

Mark noise (errors outside our code, requests aborted by the client, known and accepted ones) as
**does not need a fix** and propose a filter rule in Sentry.

## 4. Reproduction
Propose minimal reproduction steps or a test that should fail. If it cannot be
reproduced, list the hypotheses and which data/logs are missing.

## 5. Result
Update the task: the title (the symptom, not the cause), a description with the facts, the Sentry link, the severity,
labels (`bug`, area), the suggested owner/code area, reproduction steps, hypotheses.
End with a JSON block (the bugfix workflow uses it):

```json
{ "severity": "P1", "actionable": true, "duplicateOf": null, "suspectedArea": "apps/server/src/modules/tasks", "reproducible": true }
```
