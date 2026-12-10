---
name: prd-writing
description: Writing a product requirements document (PRD) with measurable acceptance criteria, ready for approval at a gate and for technical planning. Use it when you need to write down feature requirements, user stories or acceptance criteria.
---

# PRD writing

A PRD is a **contract** between product, engineering and QA. A good PRD can be approved or
rejected at a gate, and tests can be derived from it.

## Rules
1. Describe **what** and **why**, not **how** (that is the job of the technical plan).
2. Every requirement is testable. "Fast" → "the list loads in < 1 s for 1000 items".
3. One requirement = one sentence with an identifier (`R-1`, `R-2` …), so it can be quoted.
4. Write in the user's language; define the terms in a glossary.
5. If you do not know something, write it down under "Open questions": do not guess.

## Template

```markdown
# PRD: <feature name>

**Status:** draft | for approval | approved · **Author:** … · **Task:** …

## 1. Context and problem
<2–5 sentences: for whom, what problem, why now. A link to discovery.>

## 2. Goals and success metrics
- Goal: … · Metric: … (baseline X → target Y)
- Non-goals: …

## 3. Users and scenarios
- As a <role> I want <action>, so that <benefit>.

## 4. Functional requirements
| ID | Requirement | Priority (MUST/SHOULD/COULD) |
|---|---|---|
| R-1 | The user can … | MUST |

## 5. Acceptance criteria
For every MUST requirement at least one criterion in the Given/When/Then format:
- **AC-1 (R-1)**: *Given* …, *when* …, *then* ….

## 6. Non-functional requirements
Performance, accessibility (keyboard, contrast), the mobile version, permissions (who can), privacy,
i18n (the UI languages), audit.

## 7. UX
The flow step by step, empty/error/loading states, message texts.

## 8. Out of scope

## 9. Dependencies and risks

## 10. Open questions
```

## Quality check before handing over
- [ ] Every MUST has an acceptance criterion that QA can check without asking the author.
- [ ] Edge states are described: no data, no permissions, network error, edit conflict.
- [ ] The phone view and the desktop app are taken into account.
- [ ] There are no implementation decisions posing as requirements ("use Redis").
- [ ] Open questions have an owner.

Save the PRD to the project knowledge as a document of type `prd`, and the acceptance criteria additionally as
`acceptance_criteria`: the approval gate and QA will link to them.
