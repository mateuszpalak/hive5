# plugins/linear

App plugin **Linear** (PLAN §7, §11): API key, narzędzia, akcje (`linear.update`), webhook issue, sync job (okresowy pull) dla tablicy zadań. Owner: marketplace module agent (tasks agent consumes events).

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/linear/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/linear/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.
