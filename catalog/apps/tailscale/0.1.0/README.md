# Tailscale

Connect the organization's tailnet to Hive5. The integration is built into the Hive5 server: there
is no plugin code to download, and installing it only switches it on for this organization.

After installing:

1. An org admin connects Tailscale in **Settings, Integrations, Tailscale** with an OAuth client
   (recommended; scope `devices:core:read`, plus `auth_keys` with a tag the client owns for auth
   keys) or an API key.
2. **Settings, Devices, Add server (VPS)** lists the tailnet's machines and can let the new runner
   join the tailnet with a one-time auth key.

Rules (decision D51):

- Only org admins and owners install, connect, use and uninstall it.
- The OAuth client secret or API key is sealed on the server and never shown again, logged or sent
  to the browser. Hive5 talks only to `api.tailscale.com`.
- Auth keys are single use, pre-authorized and expire within an hour; Hive5 never stores them.
- **Uninstalling disconnects Tailscale**: the stored credentials are deleted. Runners that already
  joined the tailnet stay in it; remove them in the Tailscale admin console.

The desktop app's own Tailscale features (the local `tailscale status` and `tailscale serve` when
installing a server over SSH) work without this item.
