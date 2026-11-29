# CLAUDE.md

The rules for this repository are in [`AGENTS.md`](AGENTS.md) (normative) and the owner decisions
in [`docs/decisions.md`](docs/decisions.md). Read both before changing anything.

@AGENTS.md

## Claude Code notes

- Work in your own git worktree on a branch from fresh `origin/main`; other Claude sessions work
  on other issues in parallel. Never use a bare `git stash` / `git stash pop` (the stash stack is
  shared between worktrees).
- Commit with plain `git commit`: signing works through the configured SSH signer. Never pass
  `--no-gpg-sign` or override `commit.gpgsign`. End the message with the `Co-Authored-By:` trailer
  for the model you run as and include `Fixes PLQ-xxx`.
- Open the PR with `gh pr create --repo mateuszpalak/hive5 --base main` (the local `origin` may
  still point at the old `hive.git` name; GitHub redirects). End the body with
  `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Don't merge.
- Don't run `npm ci` / `npm install` for docs-only changes. For code changes, run the checks from
  `AGENTS.md` §10 that your change can break and paste the real results into the PR.
- When a subagent or a parallel PR reports a result, treat it as a claim to verify, not as
  evidence (`AGENTS.md` §10, evidence discipline).
