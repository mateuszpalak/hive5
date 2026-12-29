# plugins/github

App plugin **GitHub** (PLAN §11): PAT/App token per org, tools for agents (fetch PR/diff, comment/review), workflow actions (`github.comment`, …), PR webhook (signature verification) → `pull_request.*` events. Owner: marketplace module agent.

Layout (versions are immutable from the first release on, D90; hot-swapped by `PluginRegistry` without restarting the server):

```
plugins/github/<semver>/manifest.json   # @hive/plugin-sdk manifestSchema (kind provider|app), sha256 (required for code)
plugins/github/<semver>/index.ts        # export default defineAppPlugin((host) => ...)
```

Import only from `@hive/plugin-sdk` / `@hive/contracts` (+ npm deps installed at the root).
Compute `sha256` with `hashPluginDir()` from `@hive/plugin-sdk/node`.

**0.1.0** is the first release (D90): all texts for people and agents are in English.

**0.1.1** refuses a repository name with `.` or `..` as the owner or the name (PLQ-893): such a value could change the API path that is called with the organization token.

**0.2.0** adds four triggers (PLQ-907, D180).

| trigger | webhook events to select | permissions of the token |
|---|---|---|
| `checks.finished` | Check suites, Statuses | Checks: read (a fine-grained PAT has no such permission: Actions: read instead), Commit statuses: read, Pull requests: read, Contents: read |
| `review.submitted` | Pull request reviews | none for the event itself |
| `review_comment.created` | Pull request review comments | none for the event itself |
| `merge_conflict.found` | Pushes, Pull requests | Pull requests: read, Contents: read |

- With Actions: read instead of Checks: read, checks of other GitHub Apps are not visible to Hive5.
- Every payload has `repo`, `pr` (`number`, `head`, `headSha`, `headRepo`, `fork`, `base`, `author`, `url`), `feedback` (for the loop guard) and one of `checks` (`conclusion`, `total`, `failedCount`, `failed[]` with `name`, `conclusion`, `url`; at most 20), `review` (`id`, `state`, `author`, `body`, `commitSha`), `comment` (`id`, `reviewId`, `path`, `line`, `body`) or `conflict` (`base`, `baseSha`). `fork` is true when the head repository is unknown.
- Checks and conflicts are read after the webhook was answered (`followups.ts`: 4 reads at a time, one job per commit or branch). A server restart in that time drops them; the next delivery about the commit or branch reads again.
- `requirements.ts` remembers which webhook events were selected (`ping`) or arrived, and which permission GitHub refused; `webhook.problems` reports them.

**0.2.1** corrects the help of the token field (PLQ-954): Contents is read/write, not read, because agents push branches and workflows merge with this token. No change in behaviour.
