# plugins/claude

Provider plugin **Claude** (PLAN §5): `defineProviderPlugin` → login through `claude auth login --claudeai` with a separate `CLAUDE_CONFIG_DIR` (`ProviderUserContext.configDir`), status, logout, limits (5h window / 7 days / opus / sonnet, cache 4 min + backoff), `createSession` on `@anthropic-ai/claude-agent-sdk` (loaded on demand) with tools as in-process MCP. Owner: agents module agent.

Layout (versions are immutable from the first release on, D90; hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/claude/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), sha256 (required for code)
plugins/claude/<semver>/index.ts        # export default defineProviderPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**0.1.1** loads the Agent SDK only when a session or a limits reading needs it (`agent-sdk.ts`). The
server calls neither: it reads the models and checks that the plugin loads, and the login, limits and
runs come from the payer's devices (D60, D146). The SDK is a dev dependency of `apps/server` for types
and tests, and the server image does not contain it (D178). There 0.1.0 cannot load: a server whose
organization still has 0.1.0 installed logs `plugin activation failed` and uses the newest version.

**0.1.0** is the first release (D90): all texts for people and agents are in English.
