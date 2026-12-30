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
- **Q-1**: <one question a person can decide>
  Why: <what the answer changes: scope, time, cost, law>
  - <the option you would choose> (suggested)
  - <another option>
```

## Open questions
Hive5 reads this section and shows every question at the approval gate, with its options to choose from.
- One question = one item with an id (`Q-1`, `Q-2` …). Ask only what you cannot decide from the task.
- Indent `Why:` and the options under the question. Give 2 to 4 options, each understandable on its own.
- Mark at most one option with `(suggested)`. Leave the mark out when you have no opinion.
- Keep the marks `Q-1`, `Why:` and `(suggested)` in English, also when the document is in another language.
- No options are needed when only free text can answer the question.
- When a person has answered, move the answer into the requirements and remove the question. Keep the
  ids of the other requirements, criteria and questions, so the person sees what changed.
- When nothing is open, write "None".

## Quality check before handing over
- [ ] Every MUST has an acceptance criterion that QA can check without asking the author.
- [ ] Edge states are described: no data, no permissions, network error, edit conflict.
- [ ] The phone view and the desktop app are taken into account.
- [ ] There are no implementation decisions posing as requirements ("use Redis").
- [ ] Every open question has an id and, where it can, options with the one you suggest.

Save the PRD to the project knowledge as a document of type `prd`, and the acceptance criteria additionally as
`acceptance_criteria`: the approval gate and QA will link to them.
