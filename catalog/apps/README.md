# catalog/apps

App and provider listings **without code** (e.g. `codex`: "coming soon", `provider.status: coming_soon`,
not installable). Apps and providers with code (GitHub, Linear, Sentry, Claude) come from
`/plugins/<slug>/<version>` and are in the marketplace automatically; when a plugin with the same slug exists,
it replaces the listing from this directory. An optional `README.md` is shown as the description.
