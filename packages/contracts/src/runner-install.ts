import { z } from 'zod';
import { RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN, RUNNER_PAIRING_TOKEN_TTL_MAX_MIN, type RunnerPairingTokenInfo } from './runners.ts';
import { TAILSCALE_AUTH_KEY_RE, TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN, TAILSCALE_AUTH_KEY_TTL_MAX_MIN, TAILSCALE_DEFAULT_TAG, tailscaleTagsSchema, type TailscaleAuthKeyInfo } from './tailscale.ts';

/**
 * PLQ-532: the command that installs a runner on a VPS (PLQ-506 `runner.sh`, D48) for
 * Settings → Devices → "Add VPS" (PLQ-507). The server answers `POST /api/runners/install-command`
 * with a ready-to-copy command **and** the structured `RunnerInstallArgs` it was built from; the
 * desktop app (PLQ-533) turns the same args into the invocation it runs over SSH. Both sides use
 * the helpers below, so the flags stay the same.
 *
 * Secrets (the pairing token, the Tailscale auth key) never go into argv flags:
 * - the copy-paste command puts them in environment variables of `sudo` (`HIVE5_PAIRING_TOKEN`,
 *   `HIVE5_TAILSCALE_AUTH_KEY`). They stay visible in the shell history and, while the installer
 *   runs, in `sudo`'s process arguments to other local users. Both are single use and short-lived
 *   (15 minutes / 1 hour), so this is accepted for a command a person pastes into a fresh server;
 * - an automation (SSH) sends them on stdin instead (`runnerInstallStdinFlags` +
 *   `runnerInstallStdin`), where nothing else on the machine sees them.
 */
export const RUNNER_INSTALL_SCRIPT_URL = 'https://hive5.run/runner.sh';

/** what runner.sh accepts as `--server` (same pattern as the script) */
export const RUNNER_SERVER_URL_RE = /^https?:\/\/[A-Za-z0-9.:@_~%-]+(\[[0-9A-Fa-f:.]+\])?(:[0-9]+)?(\/[A-Za-z0-9._~/-]*)?$/;
/** what runner.sh accepts as a pairing token */
export const RUNNER_PAIRING_TOKEN_RE = /^hive_rpt_[A-Za-z0-9_-]{16,190}$/;
/** what runner.sh accepts as `--name` */
export const RUNNER_DEVICE_NAME_RE = /^[A-Za-z0-9._-][A-Za-z0-9._ -]{0,79}$/;

const serverUrlSchema = z
  .string()
  .trim()
  .max(500)
  .transform((u) => u.replace(/\/+$/, ''))
  .pipe(z.string().regex(RUNNER_SERVER_URL_RE, 'The server URL must start with https:// (or http:// on a private network)'));
const deviceNameSchema = z.string().trim().regex(RUNNER_DEVICE_NAME_RE, 'A device name may contain letters, digits, spaces and . _ -');

/** The arguments of one runner.sh invocation. Strict: a desktop never gets fields it does not know. */
export const runnerInstallArgsSchema = z.strictObject({
  serverUrl: serverUrlSchema,
  pairingToken: z.string().regex(RUNNER_PAIRING_TOKEN_RE),
  tailscaleAuthKey: z.string().regex(TAILSCALE_AUTH_KEY_RE).optional(),
  name: deviceNameSchema.optional(),
});
export type RunnerInstallArgs = z.infer<typeof runnerInstallArgsSchema>;

/** POST /api/runners/install-command (org admin) */
export const runnerInstallCommandBodySchema = z.strictObject({
  /** device name (the pairing token's name, also passed as `--name`) */
  name: deviceNameSchema.optional(),
  ttlMinutes: z.number().int().min(1).max(RUNNER_PAIRING_TOKEN_TTL_MAX_MIN).default(RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN),
  useAsMyDevice: z.boolean().default(false),
  /** the server as the VPS reaches it (e.g. its tailnet address); default: the server's base URL */
  serverUrl: serverUrlSchema.optional(),
  /** also mint a one-time Tailscale auth key (needs the integration with `auth_keys`) */
  tailscale: z
    .strictObject({
      tags: tailscaleTagsSchema.default([TAILSCALE_DEFAULT_TAG]),
      expiryMinutes: z.number().int().min(5).max(TAILSCALE_AUTH_KEY_TTL_MAX_MIN).default(TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN),
    })
    .optional(),
});
export type RunnerInstallCommandBody = z.input<typeof runnerInstallCommandBodySchema>;

export interface RunnerInstallCommandResponse {
  /** `curl -fsSL https://hive5.run/runner.sh | sudo HIVE5_PAIRING_TOKEN=… sh -s -- --server …`, shown once */
  command: string;
  /** the same invocation as data (contains the secrets; shown once) */
  args: RunnerInstallArgs;
  scriptUrl: string;
  pairingToken: RunnerPairingTokenInfo;
  tailscaleAuthKey: TailscaleAuthKeyInfo | null;
}

/** POSIX single quoting */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** runner.sh flags without any secret */
export function runnerInstallFlags(args: RunnerInstallArgs): string[] {
  return ['--server', args.serverUrl, ...(args.name ? ['--name', args.name] : [])];
}

/** the secrets as environment variables runner.sh reads */
export function runnerInstallEnv(args: RunnerInstallArgs): Record<string, string> {
  return { HIVE5_PAIRING_TOKEN: args.pairingToken, ...(args.tailscaleAuthKey ? { HIVE5_TAILSCALE_AUTH_KEY: args.tailscaleAuthKey } : {}) };
}

/** flags when the secrets come on stdin (`runnerInstallStdin`): the token line, then the auth key line */
export function runnerInstallStdinFlags(args: RunnerInstallArgs): string[] {
  return [...runnerInstallFlags(args), '--token-stdin', ...(args.tailscaleAuthKey ? ['--tailscale-auth-key-stdin'] : [])];
}

export function runnerInstallStdin(args: RunnerInstallArgs): string {
  return `${args.pairingToken}\n${args.tailscaleAuthKey ? `${args.tailscaleAuthKey}\n` : ''}`;
}

/** The copy-paste one-liner (secrets in `sudo`'s environment assignments, see above). */
export function buildRunnerInstallCommand(args: RunnerInstallArgs, scriptUrl: string = RUNNER_INSTALL_SCRIPT_URL): string {
  const env = Object.entries(runnerInstallEnv(args)).map(([k, v]) => `${k}=${shellQuote(v)}`);
  return [`curl -fsSL ${shellQuote(scriptUrl)} | sudo`, ...env, 'sh -s --', ...runnerInstallFlags(args).map(shellQuote)].join(' ');
}

/**
 * PLQ-580: a copy-paste command that contains **no secret**: it downloads runner.sh, asks for the
 * pairing token on the terminal with the shell's `read` builtin and pipes it to `--token-stdin`
 * with the `printf` builtin. The token therefore lands in neither the shell history nor any
 * process's arguments (`curl | sh` cannot take the token on stdin: there stdin is the script).
 * Works in sh, bash and zsh. The person pastes the token from the screen when asked.
 */
export function buildRunnerInstallPromptCommand(
  args: Omit<RunnerInstallArgs, 'pairingToken' | 'tailscaleAuthKey'>,
  extraFlags: readonly string[] = [],
  scriptUrl: string = RUNNER_INSTALL_SCRIPT_URL,
): string {
  const flags = [...runnerInstallFlags({ ...args, pairingToken: '' }), ...extraFlags].map(shellQuote).join(' ');
  return [
    `curl -fsSL ${shellQuote(scriptUrl)} -o runner.sh`,
    `printf 'Pairing token: '`,
    'read -r HIVE5_TOKEN',
    `printf '%s\\n' "$HIVE5_TOKEN" | sudo sh runner.sh --token-stdin ${flags}; unset HIVE5_TOKEN`,
  ].join(' && ');
}

/**
 * PLQ-586 (D64, option c1): the arguments of the command that pairs a machine by **device code**,
 * without any token: what the browser builds on its own for "Add server (VPS)" and the host card.
 */
export const runnerPairArgsSchema = z.strictObject({ serverUrl: serverUrlSchema, name: deviceNameSchema.optional() });
export type RunnerPairArgs = z.input<typeof runnerPairArgsSchema>;

/**
 * PLQ-586: the copy-paste command without any secret. runner.sh starts the device-code pairing
 * (docs/HIVE5-CORE.md §10.2) and prints an "Approve in Hive5" link and a short code; a signed-in
 * person approves it in the app, and the device becomes theirs. The code alone grants nothing, so
 * the command may sit in a shell history or a chat. Throws on a server URL or name runner.sh would
 * refuse (the browser builds this command itself).
 */
export function buildRunnerPairCommand(args: RunnerPairArgs, extraFlags: readonly string[] = [], scriptUrl: string = RUNNER_INSTALL_SCRIPT_URL): string {
  const parsed = runnerPairArgsSchema.parse(args);
  const flags = ['--server', parsed.serverUrl, ...(parsed.name ? ['--name', parsed.name] : []), ...extraFlags].map(shellQuote);
  return [`curl -fsSL ${shellQuote(scriptUrl)} | sudo sh -s --`, ...flags].join(' ');
}
