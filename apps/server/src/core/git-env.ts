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
  '-c',
  'protocol.file.allow=user',
  '-c',
  'core.commitGraph=false',
  '-c',
  'core.multiPackIndex=false',
  '-c',
  'advice.graftFileDeprecated=false',
];

const HISTORY_AS_STORED = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' } as const;

const PASSED_ENV =
  /^(PATH|HOME|LANG|LANGUAGE|TZ|TMPDIR|SSH_AUTH_SOCK|LC_[A-Z_]+|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|ALL_PROXY|https_proxy|http_proxy|no_proxy|all_proxy|GIT_SSL_CAINFO|SSL_CERT_FILE|SSL_CERT_DIR|GIT_SSH_COMMAND|GIT_SSH|XDG_CONFIG_HOME)$/;

export function gitEnv(extra: Readonly<Record<string, string>> = {}, source: Readonly<Record<string, string | undefined>> = { ...process.env }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined && PASSED_ENV.test(key)) env[key] = value;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...extra, ...HISTORY_AS_STORED };
}
