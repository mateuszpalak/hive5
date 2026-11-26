# plugins/claude

Provider plugin **Claude** (PLAN §5): `defineProviderPlugin` → login przez `claude auth login --claudeai` z osobnym `CLAUDE_CONFIG_DIR` (`ProviderUserContext.configDir`), status, wylogowanie, limity (okno 5h / 7 dni / opus / sonnet, cache 4 min + backoff), `createSession` na `@anthropic-ai/claude-agent-sdk` z narzędziami jako in-process MCP. Owner: agents module agent.

Layout (immutable versions, hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/claude/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), optional sha256
plugins/claude/<semver>/index.ts        # export default defineProviderPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.
