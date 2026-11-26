# catalog/skills

Agent Skills (`kind: skill`, `SKILL.md` + resources): review-checklist, security-review, … (one per starter agent).

Layout: `catalog/skills/<slug>/<semver>/manifest.json` (+ content files). Versions are immutable;
publish a new version directory instead of editing one. Validated with `manifestSchema` from
`@hive/plugin-sdk`; `sha256` via `hashPluginDir()`. Owner: marketplace module agent (content may be
contributed by the agent owning the feature, e.g. workflows by the workflows agent).
