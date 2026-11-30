# channel-templates: channel templates

The marketplace item kind `channel-template` (PLAN §15.1 p.10). A template describes a channel that
is created after clicking "New channel from template": type, visibility, name pattern, topic, starter
document (canvas) with variables, agents added to the channel, pinned workflows and automations
and the channel's lifetime (inactivity TTL).

```
channel-templates/<slug>/<semver>/
  manifest.json   kind: "channel-template", "channelTemplate" section
  CANVAS.md       starter document (when channelTemplate.canvas.entry = "CANVAS.md")
```

The `channelTemplate` section is validated by `channelTemplateSpecSchema` from `@hive/contracts`
(`packages/contracts/src/channel-templates.ts`), and the manifest by the marketplace module
(`apps/server/src/modules/marketplace/channel-template.ts`). Versions are immutable, and `sha256`
is computed as for other kinds (all files except manifest.json).

| field | meaning |
|---|---|
| `type` | `incident`, `feature`, `sprint`, `project`, `custom` |
| `visibility` | `public` or `private` |
| `namePattern` | channel name pattern, e.g. `inc-{{date}}-{{name}}` (turned into a slug after filling in) |
| `topic` | channel topic (may use variables) |
| `variables` | form fields: `key`, `label`, `required`, `default` (may use built-in variables, e.g. `{{date}}`), `help`, `type` (`text` or `date`: a date field) |
| `canvas` | `{ title, entry }` or `{ title, body }`; `null` = no document |
| `agents` | slugs of agents added to the channel |
| `workflows`, `automations` | slugs pinned in the channel header |
| `ttlDays` | archiving after this many days without activity; `null` = a permanent channel |

The agents, workflows and automations of a template are its dependencies: installing the template installs
them in the organization.

Built-in variables (no need to declare them): `{{name}}` (the channel topic entered in the form),
`{{date}}` (today's date, YYYY-MM-DD, in the time zone of the person creating the channel), `{{owner}}` / `{{creator}}` (who creates the channel),
`{{project}}` (the chosen project), `{{channel}}` (the final channel name, only in the topic
and the document). An unknown variable is a catalog validation error.

Built-in templates: **Incident** (`incident`, TTL 7 days, Bug Triager, workflow "Bugfix from Sentry"),
**New feature** (`feature`, Product Discovery + Tech Planner, workflow "Feature delivery", PRD),
**Sprint** (`sprint`, sprint plan, TTL 30 days), **Project** (`project-home`, the project's home
channel with working rules).

Empty optional variables: in the channel name and topic they are dropped together with empty brackets
and separators (`Sprint 4 (2026-11-30 – )` → `Sprint 4 (from 2026-11-30)`), and in the starter
document they show up as "to be decided".
