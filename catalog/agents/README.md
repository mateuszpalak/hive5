# catalog/agents

Agents (`kind: agent`). The definition is in the `agent` section of the manifest (schema `agentManifestSchema`
from `@hive/plugin-sdk`), the system instructions in the `AGENT.md` file (`agent.instructionsFile`):

```jsonc
"agent": {
  "role": "Code reviewer",
  "persona": "…",
  "instructionsFile": "AGENT.md",
  "model": "sonnet",            // sonnet | opus | haiku (provider models)
  "provider": "claude",
  "permissions": "full",        // read_only | ask_first | full
  "skills": ["review-checklist", "security-review"],
  "apps": ["github"],
  "avatar": "🔍"
}
```

`skills` and `apps` are dependencies (installed together with the agent). `services.marketplace.getInstalledItem`
returns the manifest with `agent.instructions` filled in (the content of `AGENT.md`), so the agents module does not have to
read files. Starter agents: Code Reviewer, Product Discovery, Tech Planner, Implementer,
QA Tester, Bug Triager, the team digest agent (`team-digest`).
