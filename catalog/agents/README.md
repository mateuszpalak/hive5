# catalog/agents

Agenci (`kind: agent`). Definicja jest w sekcji `agent` manifestu (schemat `agentManifestSchema`
z `@hive/plugin-sdk`), instrukcje systemowe w pliku `AGENT.md` (`agent.instructionsFile`):

```jsonc
"agent": {
  "role": "Recenzent kodu",
  "persona": "…",
  "instructionsFile": "AGENT.md",
  "model": "sonnet",            // sonnet | opus | haiku (modele providera)
  "provider": "claude",
  "permissions": "full",        // read_only | ask_first | full
  "skills": ["review-checklist", "security-review"],
  "apps": ["github"],
  "avatar": "🔍"
}
```

`skills` i `apps` są zależnościami (instalowane razem z agentem). `services.marketplace.getInstalledItem`
zwraca manifest z wypełnionym `agent.instructions` (treść `AGENT.md`), więc moduł agentów nie musi
czytać plików. Agenci startowi: Code Reviewer, Product Discovery, Tech Planner, Implementer,
QA Tester, Bug Triager, Kronikarz (digest).
