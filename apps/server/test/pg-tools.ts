import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

const POSTGRES_MAJOR = 17;
const DEBIAN_BIN_DIR = `/usr/lib/postgresql/${POSTGRES_MAJOR}/bin`;
const TOOLS = ['pg_dump', 'pg_restore', 'psql'] as const;
type Tool = (typeof TOOLS)[number];

function hasMatchingTools(dir: string): boolean {
  return TOOLS.every((tool) => {
    const { status, stdout } = spawnSync(join(dir, tool), ['--version'], { encoding: 'utf8' });
    return status === 0 && new RegExp(`\\(PostgreSQL\\) ${POSTGRES_MAJOR}\\.`).test(stdout);
  });
}

function findToolsDir(): string | null {
  const configured = process.env['HIVE_TEST_PG_BIN_DIR'];
  const dirs = configured ? [configured] : [DEBIAN_BIN_DIR, ...(process.env['PATH'] ?? '').split(':').filter(Boolean)];
  const found = dirs.find(hasMatchingTools) ?? null;
  if (!found && (configured || process.env['CI'])) {
    throw new Error(`pg_dump, pg_restore and psql ${POSTGRES_MAJOR} are required, not found in: ${dirs.join(', ')}`);
  }
  return found;
}

const toolsDir = findToolsDir();
export const pgToolsMissing = toolsDir === null;

export async function runPgTool(tool: Tool, databaseUrl: string, args: string[], input?: Buffer): Promise<Buffer> {
  if (!toolsDir) throw new Error(`${tool} ${POSTGRES_MAJOR} not found`);
  const url = new URL(databaseUrl);
  const child = spawn(join(toolsDir, tool), args, {
    env: {
      ...process.env,
      PGHOST: url.hostname,
      PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: url.pathname.slice(1),
    },
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code !== 0) throw new Error(`${tool} exited with ${code}: ${Buffer.concat(stderr).toString('utf8')}`);
  return Buffer.concat(stdout);
}
