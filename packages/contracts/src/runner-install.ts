import { z } from 'zod';
import { RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN, RUNNER_PAIRING_TOKEN_TTL_MAX_MIN, type RunnerPairingTokenInfo } from './runner-pairing.ts';
import { TAILSCALE_AUTH_KEY_RE, TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN, TAILSCALE_AUTH_KEY_TTL_MAX_MIN, TAILSCALE_DEFAULT_TAG, tailscaleTagsSchema, type TailscaleAuthKeyInfo } from './tailscale.ts';

export const RUNNER_INSTALL_SCRIPT_URL = 'https://hive5.run/runner.sh';

export const RUNNER_SERVER_URL_RE = /^https?:\/\/[A-Za-z0-9.:@_~%-]+(\[[0-9A-Fa-f:.]+\])?(:[0-9]+)?(\/[A-Za-z0-9._~/-]*)?$/;
export const RUNNER_PAIRING_TOKEN_RE = /^hive_rpt_[A-Za-z0-9_-]{16,190}$/;
export const RUNNER_DEVICE_NAME_RE = /^[A-Za-z0-9._-][A-Za-z0-9._ -]{0,79}$/;

const serverUrlSchema = z
  .string()
  .trim()
  .max(500)
  .transform((u) => u.replace(/\/+$/, ''))
  .pipe(z.string().regex(RUNNER_SERVER_URL_RE, 'The server URL must start with https:// (or http:// on a private network)'));
const deviceNameSchema = z.string().trim().regex(RUNNER_DEVICE_NAME_RE, 'A device name may contain letters, digits, spaces and . _ -');

export const runnerInstallArgsSchema = z.strictObject({
  serverUrl: serverUrlSchema,
  pairingToken: z.string().regex(RUNNER_PAIRING_TOKEN_RE),
  tailscaleAuthKey: z.string().regex(TAILSCALE_AUTH_KEY_RE).optional(),
  name: deviceNameSchema.optional(),
});
export type RunnerInstallArgs = z.infer<typeof runnerInstallArgsSchema>;

export const runnerInstallCommandBodySchema = z.strictObject({
  name: deviceNameSchema.optional(),
  ttlMinutes: z.number().int().min(1).max(RUNNER_PAIRING_TOKEN_TTL_MAX_MIN).default(RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN),
  useAsMyDevice: z.boolean().default(false),
  serverUrl: serverUrlSchema.optional(),
  tailscale: z
    .strictObject({
      tags: tailscaleTagsSchema.default([TAILSCALE_DEFAULT_TAG]),
      expiryMinutes: z.number().int().min(5).max(TAILSCALE_AUTH_KEY_TTL_MAX_MIN).default(TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN),
    })
    .optional(),
});
export type RunnerInstallCommandBody = z.input<typeof runnerInstallCommandBodySchema>;

export interface RunnerInstallCommandResponse {
  command: string;
  args: RunnerInstallArgs;
  scriptUrl: string;
  pairingToken: RunnerPairingTokenInfo;
  tailscaleAuthKey: TailscaleAuthKeyInfo | null;
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function runnerInstallFlags(args: RunnerInstallArgs): string[] {
  return ['--server', args.serverUrl, ...(args.name ? ['--name', args.name] : [])];
}

export function runnerInstallEnv(args: RunnerInstallArgs): Record<string, string> {
  return { HIVE5_PAIRING_TOKEN: args.pairingToken, ...(args.tailscaleAuthKey ? { HIVE5_TAILSCALE_AUTH_KEY: args.tailscaleAuthKey } : {}) };
}

export function runnerInstallStdinFlags(args: RunnerInstallArgs): string[] {
  return [...runnerInstallFlags(args), '--token-stdin', ...(args.tailscaleAuthKey ? ['--tailscale-auth-key-stdin'] : [])];
}

export function runnerInstallStdin(args: RunnerInstallArgs): string {
  return `${args.pairingToken}\n${args.tailscaleAuthKey ? `${args.tailscaleAuthKey}\n` : ''}`;
}

export function buildRunnerInstallCommand(args: RunnerInstallArgs, scriptUrl: string = RUNNER_INSTALL_SCRIPT_URL): string {
  const secrets = [args.pairingToken, ...(args.tailscaleAuthKey ? [args.tailscaleAuthKey] : [])].map(shellQuote).join(' ');
  const flags = runnerInstallStdinFlags(args).map(shellQuote).join(' ');
  return `curl -fsSL ${shellQuote(scriptUrl)} -o runner.sh && printf '%s\\n' ${secrets} | sudo sh runner.sh ${flags}`;
}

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

export const runnerPairArgsSchema = z.strictObject({ serverUrl: serverUrlSchema, name: deviceNameSchema.optional() });
export type RunnerPairArgs = z.input<typeof runnerPairArgsSchema>;

export function buildRunnerPairCommand(args: RunnerPairArgs, extraFlags: readonly string[] = [], scriptUrl: string = RUNNER_INSTALL_SCRIPT_URL): string {
  const parsed = runnerPairArgsSchema.parse(args);
  const flags = ['--server', parsed.serverUrl, ...(parsed.name ? ['--name', parsed.name] : []), ...extraFlags].map(shellQuote);
  return [`curl -fsSL ${shellQuote(scriptUrl)} | sudo sh -s --`, ...flags].join(' ');
}
