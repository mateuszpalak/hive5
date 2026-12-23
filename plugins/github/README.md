# plugins/github

App plugin **GitHub** (PLAN §11): PAT/App token per org, tools for agents (fetch PR/diff, comment/review), workflow actions (`github.comment`, …), PR webhook (signature verification) → `pull_request.*` events. Owner: marketplace module agent.

Layout (versions are immutable from the first release on, D90; hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/github/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), sha256 (required for code)
plugins/github/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**0.1.0** is the first release (D90): all texts for people and agents are in English.

**0.1.1** refuses a repository name with `.` or `..` as the owner or the name (PLQ-893): such a value could change the API path that is called with the organization token.
