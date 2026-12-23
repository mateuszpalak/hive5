import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ProjectRepoSourceKind } from '@hive/contracts';
import { resolvePublicHost, type NetGuardOptions } from './net-guard.ts';

export interface RepoSourcePolicy {
  dataDir: string;
  localRoots: readonly string[] | null;
  allowedPrivateHosts: readonly string[];
  lookup?: NetGuardOptions['lookup'];
}

export class RepoSourceError extends Error {
  override name = 'RepoSourceError';
}

export interface GitRemote {
  url: string;
  gitArgs: string[];
  env: Record<string, string>;
}

const NOT_IN_ROOTS = 'This server does not read repositories from this path; a server administrator can allow a folder with HIVE_REPO_ROOTS';
const IN_DATA_DIR = 'The path is inside the data directory of the server';
const SSH_COMMAND = 'ssh -o BatchMode=yes';
const REMOTE_HOST_RE = /^(?:[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?|\[[0-9a-f:.]+\])$/i;
const SCP_RE = /^git@(\[[^\]\s]+\]|[^:/\s]+):/;
const DEFAULT_PORT: Readonly<Record<string, string>> = { 'https:': '443', 'ssh:': '22' };

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
};

const realOrSame = (path: string): Promise<string> => realpath(path).catch(() => path);

function pathOfFileUrl(url: string): string {
  try {
    return fileURLToPath(new URL(url));
  } catch {
    throw new RepoSourceError('Invalid file:// address of the repository');
  }
}

function lexicalPathError(policy: Pick<RepoSourcePolicy, 'dataDir' | 'localRoots'>, path: string): string | null {
  const full = resolve(path);
  if (isInside(policy.dataDir, full)) return IN_DATA_DIR;
  return policy.localRoots === null || policy.localRoots.some((root) => isInside(root, full)) ? null : NOT_IN_ROOTS;
}

export function localRepoError(policy: Pick<RepoSourcePolicy, 'dataDir' | 'localRoots'>, kind: ProjectRepoSourceKind, source: string): string | null {
  if (kind === 'path') return lexicalPathError(policy, source);
  if (kind !== 'url' || !source.startsWith('file://')) return null;
  try {
    return lexicalPathError(policy, pathOfFileUrl(source));
  } catch (err) {
    if (err instanceof RepoSourceError) return err.message;
    throw err;
  }
}

export async function resolveLocalRepo(policy: Pick<RepoSourcePolicy, 'dataDir' | 'localRoots'>, path: string): Promise<string> {
  const refused = lexicalPathError(policy, path);
  if (refused) throw new RepoSourceError(refused);
  const real = await realpath(path).catch(() => null);
  if (!real) throw new RepoSourceError(`Repository ${path} does not exist on the server`);
  if (isInside(await realOrSame(policy.dataDir), real)) throw new RepoSourceError(IN_DATA_DIR);
  if (policy.localRoots !== null) {
    const roots = await Promise.all(policy.localRoots.map(realOrSame));
    if (!roots.some((root) => isInside(root, real))) throw new RepoSourceError(NOT_IN_ROOTS);
  }
  return real;
}

function parseRemote(raw: string): { protocol: string; host: string; port: string; url: string } {
  const scp = SCP_RE.exec(raw);
  if (scp) return { protocol: 'ssh:', host: scp[1]!, port: '22', url: raw };
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const port = url ? DEFAULT_PORT[url.protocol] : undefined;
  if (!url || !port) throw new RepoSourceError('Git address: https://…, git@… or ssh://…');
  return { protocol: url.protocol, host: url.hostname, port: url.port || port, url: url.href };
}

const onlyProtocol = (name: string): string[] => ['-c', 'protocol.allow=never', '-c', `protocol.${name}.allow=always`];

function sshCommand(host: string, port: string, address: string): string {
  const knownHost = port === '22' ? host : `[${host}]:${port}`;
  return `${SSH_COMMAND} -o HostName=${address} -o 'HostKeyAlias=${knownHost}'`;
}

export async function resolveGitRemote(policy: RepoSourcePolicy, raw: string): Promise<GitRemote> {
  if (raw.startsWith('file://')) {
    const real = await resolveLocalRepo(policy, pathOfFileUrl(raw));
    return { url: pathToFileURL(real).href, gitArgs: onlyProtocol('file'), env: {} };
  }
  const remote = parseRemote(raw);
  if (!REMOTE_HOST_RE.test(remote.host)) throw new RepoSourceError('The git address has an invalid host');
  const host = remote.host.replace(/^\[|\]$/g, '').toLowerCase();
  const addresses = policy.allowedPrivateHosts.includes(host) ? null : await resolvePublicHost(host, policy);
  if (remote.protocol === 'ssh:') {
    const address = addresses?.find((a) => !a.includes(':')) ?? addresses?.[0];
    return { url: remote.url, gitArgs: onlyProtocol('ssh'), env: { GIT_SSH_COMMAND: address ? sshCommand(host, remote.port, address) : SSH_COMMAND } };
  }
  const redirects = ['-c', `http.followRedirects=${host === 'github.com' ? 'initial' : 'false'}`];
  const pinned = addresses ? ['-c', `http.curloptResolve=${host}:${remote.port}:${addresses.map((a) => (a.includes(':') ? `[${a}]` : a)).join(',')}`] : [];
  return { url: remote.url, gitArgs: [...onlyProtocol('https'), ...redirects, ...pinned], env: {} };
}
