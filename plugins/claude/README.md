# plugins/claude

Provider plugin **Claude** (PLAN §5): `defineProviderPlugin` → login through `claude auth login --claudeai` with a separate `CLAUDE_CONFIG_DIR` (`ProviderUserContext.configDir`), status, logout, limits (5h window / 7 days / opus / sonnet, cache 4 min + backoff), `createSession` on `@anthropic-ai/claude-agent-sdk` with tools as in-process MCP. Owner: agents module agent.

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/claude/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/claude/<semver>/index.ts        # export default defineProviderPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**1.7.0 (PLQ-474)**: all texts for people and agents (settings, tool descriptions, errors, prompts, model labels, changelog) are in English; behaviour is unchanged. Older versions stay as published.
