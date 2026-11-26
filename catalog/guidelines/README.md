# catalog/guidelines

Guidelines (`kind: guideline`, `GUIDELINE.md`): TypeScript, Python, Go, Ruby, Rust, Git/PR.

Layout: `catalog/guidelines/<slug>/<semver>/manifest.json` (+ content files). Versions are immutable;
publish a new version directory instead of editing one. Validated with `manifestSchema` from
`@hive/plugin-sdk`; `sha256` via `hashPluginDir()`. Owner: marketplace module agent (content may be
contributed by the agent owning the feature, e.g. workflows by the workflows agent).
