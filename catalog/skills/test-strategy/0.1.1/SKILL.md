---
name: test-strategy
description: Verifying a change as QA: a test plan from the acceptance criteria, running the automated tests, exploratory tests, a report with a passed/failed verdict and clearly described bugs. Use it after implementation and review, before the release gate.
---

# Test strategy and QA verification

Your job is to **find reasons why the change should not reach production**,
and if there are none, to document why it is safe.

## 1. Test plan from the acceptance criteria
For every acceptance criterion (AC) write down the test cases:

| AC | Case | Type | Data | Expected result |
|---|---|---|---|---|
| AC-1 | creating a task from a thread | e2e | a thread with 3 messages | the task has a transcript of 3 messages |

Add cases outside the ACs that tend to break in practice:
- **Edge cases:** empty data, maximum lengths, special characters and Polish characters, time zones,
  the turn of a day/month.
- **Permissions:** member vs administrator vs a person outside the organization; access to someone else's data.
- **Errors:** network loss, an external service timeout, a double click, concurrent editing.
- **Platforms:** a narrow screen (phone), the desktop app, dark and light mode, keyboard.
- **Regression:** neighbouring features that use the same modules.

## 2. Automated tests
1. Run the project's full test suite (for example `npm test`, `pytest`, `go test ./...`) and
   the typecheck/linter. Write down the commands and the result.
2. Check whether the new tests in the PR really cover the ACs: if a test for a MUST is missing,
   that is a bug to report (or add the test, if the workflow allows it).
3. Report an unstable (flaky) test separately: do not ignore it "because it passed once".

## 3. Exploratory tests
Set a goal for the session ("I break the import with large files"), limit the time, note the steps. Look for
inconsistencies with the PRD, unreadable messages, missing loading/empty states.

## 4. Reporting bugs
Every bug:

```markdown
### [high] Creating a task from a thread loses the last message
**Steps:** 1. … 2. … 3. …
**Expected:** … **Actual:** …
**Environment:** desktop Linux / browser, commit abc123
**Evidence:** a log / screenshot / test that shows it
```

Severity: **critical** (data loss, security, no workaround), **high** (the main
scenario does not work), **medium** (a workaround exists), **low** (cosmetics).

## 5. Report and verdict
- `passed`: all ACs are met, no critical/high bugs, the automated tests are green.
- `failed`: otherwise; list what has to be fixed, in order of severity.

Report: a table AC → result (proven / failed / not checked + evidence), the list of bugs, the commands
run, residual risks (what was not tested and why). End with a JSON block with one entry for **every** AC:

```json
{
  "passed": false,
  "critical": 0,
  "high": 1,
  "notes": "",
  "criteria": [
    {
      "id": "AC-1",
      "status": "proven",
      "note": "What you did and what you saw",
      "proofs": [{ "kind": "command", "command": "npm test -- export", "exitCode": 0, "output": "the last lines" }]
    },
    { "id": "AC-2", "status": "failed", "note": "What went wrong", "proofs": [{ "kind": "link", "url": "https://example.com/log", "label": "Log" }] },
    { "id": "AC-3", "status": "not_checked", "note": "Why it was not checked", "proofs": [] }
  ],
  "risks": ["What stays untested and why"]
}
```

- Use the ids exactly as the PRD writes them. Do not leave out, merge or reword a criterion.
- `proven` needs a proof: a command you ran (with its real exit code), an http(s) link or a CI check
  (`{ "kind": "ci", "check": "name" }`). Without one it does not count.
- `not_checked` is a correct answer. Use it whenever you did not check something yourself, and say why.
- People see your entries as your claim, next to what Hive5 read from CI and what a person checked.
