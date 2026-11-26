# plugins/linear

App plugin **Linear** (PLAN §7, §11). Versions are immutable and hot-swapped by `PluginRegistry`.

```
plugins/linear/1.0.0/manifest.json   # kind: app, settings, webhooks, tools, actions
plugins/linear/1.0.0/index.ts        # defineAppPlugin(...)
plugins/linear/1.0.0/client.ts       # GraphQL client (fetch from AppContext)
plugins/linear/1.0.0/mapping.ts      # Linear ⇄ Hive5 (priority, state ⇄ column, project mapping)
plugins/linear/1.0.0/webhook.ts      # Linear-Signature (HMAC-SHA256, replay window 5 min), payload parsing
plugins/linear/1.0.0/tools.ts        # agent tools + workflow actions
plugins/linear/tests/                # vitest (outside the version dir, so it is not part of the hash)
```

- **Settings**: `apiKey` (secret), `team` (key or id, comma separated), `defaultProject`, `projectMapping`
  (`"Website => web, ENG => backend"`), `statusMapping` (`"QA => in_review"`), `webhookSecret`, `pushStatus`,
  `syncIntervalMinutes` (0 = webhook only), `initialSyncDays`.
- **Webhook**: `POST /api/plugins/linear/webhook?org=<orgId>` (canonical, tasks module) or the alias `POST /webhooks/linear/<orgId>` (marketplace)
  (tasks module). Linear → Settings → API → Webhooks, resource types *Issues* and *Comments*.
- **Agent tools**: `linear_get_issue`, `linear_search_issues`, `linear_update_issue`, `linear_comment`.
- **Workflow actions**: `linear.update`, `linear.comment`, `linear.create_issue`.
- **Task sync**: the `taskSync` extension (`version: 1`, see `types.ts`) is used by the tasks module, which owns
  the scheduling and the task tables; the plugin declares no generic `syncJobs`.
