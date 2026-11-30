# catalog/skills

Skills in the [Agent Skills](https://docs.claude.com/en/docs/agents-and-tools/agent-skills) format:
`SKILL.md` with YAML frontmatter (`name` = slug, `description`: *when* the agent should reach for the skill,
max. 1024 characters) and a Markdown body; optionally extra files (scripts, templates) next to it.
The agents module materializes them into `.claude/skills/<slug>/SKILL.md` in the agent's workspace.

Starter skills end their answer with a JSON block read by the workflow (described in `workflows/README.md`).
Validation: `validateSkillMd()` in `apps/server/src/modules/marketplace/formats.ts`.
