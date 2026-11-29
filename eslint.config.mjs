// The checkout's own copy, not the `@hive/eslint-config` package: the config resolves `apps/*/src`
// from its own location, and a nested checkout (e.g. a git worktree under `.claude/worktrees/`)
// would otherwise pick up the parent checkout's package and lint module boundaries against the
// wrong tree (the rule then silently never fires).
export { default } from './tools/eslint-config/index.mjs';
