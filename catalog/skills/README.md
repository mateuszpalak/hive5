# catalog/skills

Skille w formacie [Agent Skills](https://docs.claude.com/en/docs/agents-and-tools/agent-skills):
`SKILL.md` z frontmatterem YAML (`name` = slug, `description` — *kiedy* agent ma sięgnąć po skill,
maks. 1024 znaki) i treścią w Markdownie; opcjonalnie dodatkowe pliki (skrypty, szablony) obok.
Moduł agentów materializuje je do `.claude/skills/<slug>/SKILL.md` w workspace agenta.

Skille startowe kończą odpowiedź blokiem JSON czytanym przez workflow (opis w `workflows/README.md`).
Walidacja: `validateSkillMd()` w `apps/server/src/modules/marketplace/formats.ts`.
