import { HttpError } from '../../sdk.ts';

export const GITHUB_CREDENTIAL_HELPER = '!f() { test "$1" = get && test -n "$HIVE_GIT_TOKEN" && echo username=x-access-token && echo "password=$HIVE_GIT_TOKEN"; }; f';

const SAFE_KEYS: readonly RegExp[] = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|compression|bigfilethreshold)$/,
  /^remote\.[^\n]+\.(fetch|tagopt|prune|mirror)$/,
  /^branch\.[^\n]+\.(remote|merge|rebase|pushremote)$/,
  /^user\.(name|email)$/,
  /^init\.defaultbranch$/,
  /^extensions\.(objectformat|worktreeconfig)$/,
  /^advice\.[a-z]+$/,
  /^(pull\.(rebase|ff)|push\.(default|autosetupremote)|fetch\.prune|gc\.auto|commit\.gpgsign|tag\.gpgsign)$/,
];
const REMOTE_URL_KEY = /^remote\.[^\n]+\.(url|pushurl)$/;
const SAFE_REMOTE_URL = /^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/|\/)/;
const CREDENTIAL_HELPER_KEY = 'credential.https://github.com.helper';
const REPO_SCOPES = new Set(['local', 'worktree']);

export class UnsafeGitConfigError extends HttpError {
  override name = 'UnsafeGitConfigError';
  readonly keys: readonly string[];
  constructor(keys: readonly string[]) {
    super(409, 'conflict', `The workspace git configuration sets ${keys.join(', ')}, which Hive5 does not run on the server; remove it from .git/config and try again`);
    this.keys = keys;
  }
}

export function parseScopedConfig(nulList: string): { scope: string; key: string; value: string }[] {
  const parts = nulList.split('\0');
  const out: { scope: string; key: string; value: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const entry = parts[i + 1]!;
    const newline = entry.indexOf('\n');
    out.push({ scope: parts[i]!, key: (newline < 0 ? entry : entry.slice(0, newline)).toLowerCase(), value: newline < 0 ? '' : entry.slice(newline + 1) });
  }
  return out;
}

function allowed(key: string, value: string): boolean {
  if (key === CREDENTIAL_HELPER_KEY) return value === GITHUB_CREDENTIAL_HELPER;
  if (REMOTE_URL_KEY.test(key)) return SAFE_REMOTE_URL.test(value);
  return SAFE_KEYS.some((re) => re.test(key));
}

export function unsafeRepoConfigKeys(nulList: string): string[] {
  const keys = parseScopedConfig(nulList)
    .filter((e) => REPO_SCOPES.has(e.scope) && !allowed(e.key, e.value))
    .map((e) => e.key);
  return [...new Set(keys)];
}
