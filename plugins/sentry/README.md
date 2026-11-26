# plugins/sentry

App plugin **Sentry** (PLAN §9, §11): auth token, webhook issue → zdarzenie `issue.created` (automatyzacja „Nowy błąd w Sentry → zadanie + workflow bugfix”), narzędzia do pobierania szczegółów błędu. Owner: marketplace module agent.

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/sentry/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/sentry/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.
