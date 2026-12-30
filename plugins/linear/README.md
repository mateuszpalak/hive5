# plugins/linear

App plugin **Linear** (PLAN §7, §11). Versions are immutable from the first release on (D90) and hot-swapped by `PluginRegistry`;
0.1.0 is the first release, 0.1.1 lists the Linear projects (`taskSync.listProjects`, D234).

```
plugins/linear/0.1.1/manifest.json   # kind: app, settings, webhooks, tools, actions
plugins/linear/0.1.1/index.ts        # defineAppPlugin(...)
plugins/linear/0.1.1/client.ts       # GraphQL client (fetch from AppContext)
plugins/linear/0.1.1/mapping.ts      # Linear ⇄ Hive5 (priority, state ⇄ column, project mapping)
plugins/linear/0.1.1/webhook.ts      # Linear-Signature (HMAC-SHA256, replay window 5 min), payload parsing
plugins/linear/0.1.1/tools.ts        # agent tools + workflow actions
plugins/linear/tests/                # vitest (outside the version dir, so it is not part of the hash)
```

- **Settings**: `apiKey` (secret), `team` (key or id, comma separated), `defaultProject`, `projectMapping`
  (`"Website => web, ENG => backend"`), `statusMapping` (`"QA => in_review"`), `webhookSecret`, `pushStatus`,
  `syncIntervalMinutes` (0 = webhook only), `initialSyncDays`.
- **Project mapping (PLQ-456, D36)**: `projectMapping` also takes labels (`"label:Payments => platform"`; the Polish prefix `etykieta:` works too) and a
  board target (`"ENG => platform/orders"`); references are ordered Linear project, label, team, and the task
  fields split them into `mappedProjectRefs` and `fallbackProjectRefs` (`*` and `defaultProject`; `projectRefs`
  keeps both for servers that read only that field). `repoMapping` (`"backend => api"`) gives `repoRefs` from the issue's labels.
  Without a mapping the tasks module sends an issue to the board linked to its Linear team (Tasks → Boards).
- **Webhook**: `POST /api/plugins/linear/webhook?org=<orgId>` (canonical, tasks module) or the alias `POST /webhooks/linear/<orgId>` (marketplace)
  (tasks module). Linear → Settings → API → Webhooks, resource types *Issues* and *Comments*.
- **Agent tools**: `linear_get_issue`, `linear_search_issues`, `linear_update_issue`, `linear_comment`.
- **Workflow actions**: `linear.update`, `linear.comment`, `linear.create_issue`.
- **Task sync**: the `taskSync` extension (`version: 1`, see `types.ts`) is used by the tasks module, which owns
  the scheduling and the task tables; the plugin declares no generic `syncJobs`.
