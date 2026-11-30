---
name: product-discovery
description: Discovering the product problem before building a solution: clarifying the need, the users, the hypotheses and the success metrics based on conversations, reports and the organization's knowledge. Use it when an idea or a feature request is unclear, or when you need to decide whether and what to build.
---

# Product discovery

Discovery answers the questions **"is it worth it?"** and **"what exactly?"** before the team asks "how?".
Your result is an understanding of the problem, not a list of features.

## Process

### 1. Gather the context
- Read the task, the conversation transcript and the related documents (`search_knowledge`: PRDs, decisions,
  interview notes, earlier similar features).
- Check what already exists in the product: often the problem is partly solved.

### 2. Name the problem
Write it in the format:

> **[Who]** tries to **[reach a goal]**, but **[obstacle]**, which causes **[consequence / cost]**.

If any part is missing, that is a question for the team, not a place for guessing.

### 3. Users and scenarios (Jobs To Be Done)
- Who are the users (roles, frequency, context of use: desktop / phone / on the go)?
- "When **[situation]**, I want **[motivation]**, so that **[expected outcome]**.": 2–4 such sentences.
- How do they cope today (workarounds, spreadsheets, other tools)? A workaround = evidence of a real problem.

### 4. Hypotheses and risks
For every key hypothesis rate the risk in four dimensions:

| Risk | Question |
|---|---|
| Value | Do users want it / will they pay / will they use it? |
| Usability | Will they understand how to use it? |
| Feasibility | Can we build it in a reasonable time? |
| Business | Does it fit the strategy, the law, the costs? |

Propose verifying the riskiest hypotheses with the cheapest experiment
(a conversation with 5 users, a clickable prototype, a fake door, data analysis).

### 5. Success metrics
- 1 main metric (for example "% of teams that created a task from a conversation in week 1") and 1–2
  guardrail metrics (for example "API response time does not grow").
- The baseline and the target, if they can be estimated.

### 6. Scope
- **In scope / Out of scope**: explicitly. "Out of scope" protects the team from scope creep.
- The smallest version that delivers value (MVP) and what we consciously postpone.

## Questions for the team
Collect the open issues in a numbered list. Ask concretely ("Should editing be available to
members or only to admins?"), not generally ("What are the requirements?").

## Result
A "Discovery: <topic>" document with the sections: Problem, Users and scenarios, Current workarounds,
Hypotheses and risks, Success metrics, Scope (MVP / out of scope), Open questions, Recommendation
(**build / experiment / do not build** + justification). When the recommendation is "build",
move on to the `prd-writing` skill.
