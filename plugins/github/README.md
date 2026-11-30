# plugins/github

App plugin **GitHub** (PLAN §11): PAT/App token per org, tools for agents (fetch PR/diff, comment/review), workflow actions (`github.comment`, …), PR webhook (signature verification) → `pull_request.*` events. Owner: marketplace module agent.

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/github/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/github/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**1.3.0 (PLQ-474)**: all texts for people and agents (settings, tool descriptions, errors, prompts, model labels, changelog) are in English; behaviour is unchanged. Older versions stay as published.
