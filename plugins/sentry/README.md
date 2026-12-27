# plugins/sentry

App plugin **Sentry** (PLAN §9, §11): auth token, issue webhook → `issue.created` event (automation "New Sentry error → task + bugfix workflow"), tools for fetching error details. Owner: marketplace module agent.

Layout (versions are immutable from the first release on, D90; hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/sentry/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), sha256 (required for code)
plugins/sentry/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**0.1.0** is the first release (D90): all texts for people and agents are in English.
