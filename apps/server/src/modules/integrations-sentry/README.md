# Server module: `integrations-sentry`

The Hive5 side of the `sentry` app plugin (D36, PLQ-599, D97): which project and repository a
Sentry error belongs to. The plugin itself (webhooks, polls, tools) stays a generic app of the
apps module (D100).

An optional module (D86): an org admin or owner switches it off in Settings → Features; no row in
`org_modules` means on, so every org keeps what it had. While it is off in an org, Sentry events
get no project or repository from Hive5 (a plugin-given `projectId` or `repoId` is still dropped)
and the plugin sees only the explicit older rows. Nothing is deleted. It has no tables and no
migrations; the Sentry project stays in `project_repos.sentry_project` and
`projects.settings.sentryProject` (core, f1).

## Files

| file | what |
|---|---|
| `index.ts` | manifest (`optional: true`), registers the project mapping with apps in `onReady` |
| `service.ts` | `ctx.services.sentry` (D193): is Sentry connected, the Sentry project of a repository, the deploy of a commit, the health of a release |
| `client.ts` | read-only GET with the plugin's token through `ctx.appFetch`; failures are a reason (`no_permission`, `rate_limited` with a time, `failed`), never Sentry's text or the token |
| `releases.ts` | which release and deploy contain a commit, other releases, sessions, new errors; every list is capped |
| `mapping.ts` | the `sentry` project mapping: derived `projects`, the project and repository of a payload's `sentryProject`, the check of a `projects` patch |

## Order (PLQ-599)

One order, and the plugin's own `projectId` is ignored: an older explicit row (`settings.projects`,
read-only, only removable; migration 616 of automations moved the unambiguous ones), then a
repository with that Sentry project (primary first, then the oldest project), then
`projects.settings.sentryProject` (project only). A `projects` patch that adds or changes a row is
refused (`sentryMappingInProjects`).
