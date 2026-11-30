---
name: root-cause-analysis
description: Finding the root cause of a bug (not only the symptom): hypotheses, evidence in code and logs, a regression test and a short report with conclusions. Use it before fixing a production bug and after an incident.
---

# Root cause analysis (RCA)

Fixing the symptom without understanding the cause comes back as another bug. The goal is the answer:
**why it happened and why our process did not catch it**.

## Method
1. **Describe the symptom precisely**: what, where, since when, how often, whom it affects.
2. **Timeline**: deploys, configuration changes, migrations, provider changes around
   `firstSeen`. `git log -p --since … -- <files from the stack trace>` and `git blame` of the failing line.
3. **Hypotheses**: list 2–5 possible causes. For each: what evidence confirms or
   refutes it and how to get it cheaply.
4. **Verification**: a local reproduction or a test, reading data (read-only!), logs.
   Reject hypotheses with evidence, not intuition.
5. **5 whys**: from the symptom to the cause in the code and further to the process cause:
   > A `TypeError` exception → `user.settings` is `null` → SSO users have no settings
   > record → the migration created the record only for e-mail sign-up → no test for the
   > SSO path → no acceptance criterion for SSO in the PRD.
6. **Regression test**: write a test that fails before the fix. It is a necessary condition of the fix.
7. **Minimal fix** + a separate list of preventive actions (validation, alert, test,
   process change).

## Pitfalls
- A correlation with a deploy is not evidence: check whether the changed code is on the failing path.
- "Cannot reproduce" often means different data, a different time zone, permissions or a race.
- Do not change production data during the analysis.

## Report

```markdown
# RCA: <symptom>
**Impact:** … **Time window:** … **Detected by:** Sentry / a user
## Root cause
## Why we did not detect it earlier
## Fix (PR link) and regression test
## Preventive actions (owner, deadline)
```

Save the report in the project knowledge (type `note`, tag `rca`): later triages will find it.
