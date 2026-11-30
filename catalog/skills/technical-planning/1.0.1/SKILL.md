---
name: technical-planning
description: Preparing a technical plan and architectural decisions (ADRs) based on an approved PRD: splitting into steps, the impact on contracts and data, risks, the test and rollout strategy. Use it before implementing any change bigger than a single fix.
---

# Technical planning

The plan should let the implementer (a person or an agent) **deliver the change in small,
safe steps** and give the gate reviewers a point of reference.

## 1. Reconnaissance
- Read the PRD and the acceptance criteria. Every MUST requirement must have a place in the plan.
- Look through the code: where the logic lives, what the contracts are (API, events, DB schemas), which tests
  exist, which patterns the project uses. Cite file paths.
- Read the project rules (guidelines) and earlier ADRs (`search_knowledge type:adr`).

## 2. Options and decision
For every significant decision consider **2–3 options** and write an ADR:

```markdown
# ADR-NNN: <decision>
**Status:** proposed · **Date:** …
## Context
## Options
1. …: pros / cons / cost
2. …
## Decision
## Consequences (what becomes easier, what becomes harder, what will have to be done later)
```

Prefer solutions that are boring, reversible and consistent with the project's existing patterns.

## 3. Change plan

```markdown
# Plan: <feature>
## Scope of changes
- Backend: … (files/modules)
- Frontend: …
- Data: migrations (names, whether reversible, whether they lock tables, backfill)
- Contracts: new/changed endpoints and events, backward compatibility

## Steps (each ends with green tests and can be a separate commit/PR)
1. …: verification: …
2. …

## Requirements mapping
| Requirement | Step | Test |
|---|---|---|
| R-1 | 2 | `invoice.test.ts` "creates an invoice…" |

## Test strategy
Unit / integration / e2e: what and where; test data.

## Rollout
Order (migration → backend → frontend), feature flag, rollback plan, metrics/alerts to watch.

## Risks and unknowns
| Risk | Probability | Impact | Mitigation |

## Estimate
S / M / L for each step + in total; what could change it.
```

## Rules of a good plan
- Steps are **vertical** (they deliver a working slice), not "the whole backend first".
- No step leaves `main` broken; unfinished features behind a flag.
- Migrations and contract changes go *expand → migrate → contract*.
- The plan lists the things we do **not** change, if someone might expect them.
- If the PRD is contradictory or incomplete, stop and list the questions instead of guessing.
