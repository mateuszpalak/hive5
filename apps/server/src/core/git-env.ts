export const HARDENED_GIT_ARGS: readonly string[] = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'protocol.ext.allow=never',
];

const PASSED_ENV = /^(PATH|HOME|LANG|LANGUAGE|TZ|TMPDIR|SSH_AUTH_SOCK|LC_[A-Z_]+)$/;

export function gitEnv(extra: Readonly<Record<string, string>> = {}, source: Readonly<Record<string, string | undefined>> = { ...process.env }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined && PASSED_ENV.test(key)) env[key] = value;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...extra };
}
