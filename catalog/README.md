# catalog: marketplace content

Built-in Hive5 marketplace items (PLAN §6). The `marketplace` module loads them
(`apps/server/src/modules/marketplace/catalog.ts`) at startup and after `POST /api/marketplace/catalog/reload`.
Code plugins (app/provider) live in `/plugins/<slug>/<version>` and appear in the marketplace automatically.

```
catalog/
  agents/<slug>/<semver>/       manifest.json (kind: agent, "agent" section) + AGENT.md (instructions)
  skills/<slug>/<semver>/       manifest.json (kind: skill) + SKILL.md (Agent Skills: frontmatter name/description)
  guidelines/<slug>/<semver>/   manifest.json (kind: guideline) + GUIDELINE.md
  workflows/<slug>/<semver>/    manifest.json (kind: workflow) + workflow.json   → format: workflows/README.md
  automations/<slug>/<semver>/  manifest.json (kind: automation) + automation.json → format: automations/README.md
  apps/<slug>/<semver>/         app/provider listings WITHOUT code (e.g. codex "coming soon"); when plugins/<slug> exists, the plugin wins
```

## Rules

- **Versions are immutable** (from the first release on; every item started again at 0.1.0 before it, D90). A change = a new version directory (semver) + an entry in the manifest's `changelog`
  (newest on top, with the history of previous ones). Organizations with an older version installed see
  "Update available" and the changelog since their version.
- The manifest is validated by `manifestSchema` from `@hive/plugin-sdk` (`kind`, `slug` = directory name,
  `version` = version directory name, `name`, `description`, `author`, `icon` (emoji), `category`,
  `tags`, `changelog`, `dependencies`).
- `sha256` is computed automatically (`hashPluginDir`: all files except manifest.json). If
  the manifest declares `sha256`, it must match; otherwise the version is rejected.
- **Dependencies:** `dependencies.skills | apps | agents | guidelines` as `"slug"` or `"slug@^0.1.0"`.
  For agents `agent.skills` and `agent.apps` are dependencies too. Automations can also
  declare `dependencies.workflows` (a marketplace module extension). Installing an item
  installs the missing dependencies (the highest version matching the range), uninstalling removes
  dependencies installed only "by the way", as long as nothing else uses them.
- Content for people and agents is written in English; technical names (slugs, fields) in English too.
- Every catalog change is checked by the test `apps/server/src/modules/marketplace/starter-catalog.test.ts`
  (valid manifests and formats, resolvable dependencies, workflows/automations declare
  everything they use).

## Starter catalog

| Kind | Items |
|---|---|
| Agents | Guide (`hive5-guide`, built in: installed in every organization, cannot be removed, D106), Code Reviewer, Product Discovery, Tech Planner, Implementer, QA Tester, Bug Triager, the team digest agent (`team-digest`) |
| Skills | hive5-product-guide (the Guide's, built in), review-checklist, security-review, product-discovery, prd-writing, technical-planning, incremental-implementation, test-strategy, bug-triage, root-cause-analysis, daily-digest |
| Rules | TypeScript, Python, Go, Ruby, Rust, Git and pull requests |
| Workflows | Feature delivery, Bugfix from Sentry, Code review PR |
| Automations | New Sentry error → task + bugfix, New PR → Code Reviewer, Daily digest at 9:00 |
| Apps / providers | GitHub, Linear, Sentry, Claude (from `/plugins`), Codex (coming soon) |

## Goals of a project

Product Discovery, Tech Planner and the PRD skill read one knowledge document of the project titled exactly
**Project goals** (D240). People write it, in any language, for example:

```markdown
## Teams that stay
- Metric: teams active in week 4
- Today: 22 %
- Target: 35 % by the end of June
```

Keep it to one or two goals. A PRD and a plan then name the goal they support or say "supports no goal". It informs
the person at the gate and blocks nothing. Without the document the agents work as before and say once that none exists.

## Organization items

Users create their own skills, rules, agents, workflows and automations in the UI ("Create your own").
They are stored in the database (`marketplace_org_items`) as drafts, and after
"Publish to the organization marketplace" they become an immutable version visible only in that organization
(materialized to `<HIVE_DATA_DIR>/marketplace/orgs/<orgId>/<kind>s/<slug>/<version>/` in the same
file layout as the built-in catalog).
