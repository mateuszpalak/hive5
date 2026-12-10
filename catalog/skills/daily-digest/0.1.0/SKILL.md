---
name: daily-digest
description: Preparing a short daily summary of the team's work (tasks, workflows waiting for approval, errors, PRs) for the team channel. Use it in the morning digest automation or when someone asks for a summary of the last 24 hours.
---

# Daily team digest

The digest is read in 30 seconds over the morning coffee. It should say **what needs attention today**,
and only then what happened.

## Sources (the last 24 h, and on Monday: since Friday morning)
- tasks: new, moved to *Done*, blocked, overdue, unassigned with
  high priority;
- workflows: runs waiting at an approval gate (who approves, since when), failed steps;
- errors: new Sentry issues and their severity from triage;
- PRs: open without a review for > 24 h, merged;
- knowledge: new PRDs/ADRs.

## Format (Markdown, at most about 15 lines)

```markdown
**☀️ Digest: Tuesday, 12 March**

**Needs attention**
- ⏳ The "Plan approval" gate in *CSV export* has been waiting for 2 days: @Anna
- 🐞 P1: `TypeError` in the export (37 users) → HIVE-142

**Yesterday**
- ✅ Finished: HIVE-131 Board filters, HIVE-135 Login fix
- 🔀 Merged PRs: 4 · 🆕 New tasks: 6

**Planned for today**
- Review of PR #88 (Code Reviewer), QA tests for HIVE-140
```

## Rules
- Things that block people come first; every item has a link/identifier and an owner.
- No padding and no repeating items that were in the previous day's digest and have not
  changed.
- Use names of days and months in the reply language, Europe/Warsaw time.
- **If nothing important happened, answer exactly `BRAK_ZMIAN`**: the automation
  then publishes nothing (we do not spam the channel).
