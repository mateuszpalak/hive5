# plugins/github

App plugin **GitHub** (PLAN §11): token PAT/App per org, narzędzia dla agentów (pobierz PR/diff, komentarz/review), akcje workflow (`github.comment`, …), webhook PR (weryfikacja podpisu) → zdarzenia `pull_request.*`. Owner: marketplace module agent.

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/github/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/github/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.
