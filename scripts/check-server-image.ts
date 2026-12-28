import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PROPRIETARY_PACKAGE = /(?:^|\/)@anthropic-ai\/claude-(?:code|agent-sdk)(?:-[^/]+)?(?:\/|$)/;
const CLAUDE_BINARY = /(?:^|\/)claude(?:\.exe)?$/;
const SERVER_ENTRY = 'app/apps/server/src/main.ts';
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
const LISTED_PER_IMAGE = 20;

const LOAD_NEWEST_PLUGINS = `
const { PluginRegistry } = await import('/app/apps/server/src/core/plugins.ts');
const { createLogger } = await import('/app/apps/server/src/core/logger.ts');
const registry = new PluginRegistry({ pluginsDir: '/app/plugins', dataDir: '/tmp/plugin-check', baseUrl: 'http://localhost', log: createLogger({ level: 'warn' }) });
const slugs = new Set((await registry.scan()).map((plugin) => plugin.slug));
if (!slugs.has('claude')) throw new Error('the image has no claude plugin');
for (const slug of slugs) {
  const { info } = await registry.load(slug);
  console.log('loaded ' + slug + '@' + info.version);
}
await registry.close();
`;

export function proprietaryPaths(files: readonly string[]): string[] {
  return files.filter((file) => PROPRIETARY_PACKAGE.test(file) || CLAUDE_BINARY.test(file));
}

export function layersOf(manifestJson: string): string[] {
  const images = JSON.parse(manifestJson) as { Layers?: string[] }[];
  const layers = images.flatMap((image) => image.Layers ?? []);
  if (!layers.length) throw new Error('the saved image lists no layers');
  return layers;
}

function run(command: string, args: string[], input?: string): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, ...(input === undefined ? {} : { input }) });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed (${result.status ?? result.signal}): ${result.stderr.slice(-2000)}`);
  return result.stdout;
}

function filesInEveryLayer(image: string): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'hive-server-image-'));
  try {
    const archive = path.join(dir, 'image.tar');
    run('docker', ['save', '--output', archive, image]);
    run('tar', ['-xf', archive, '-C', dir]);
    return layersOf(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).flatMap((layer) => run('tar', ['-tf', path.join(dir, layer)]).split('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(image: string | undefined): void {
  if (!image) throw new Error('usage: node scripts/check-server-image.ts <local image>');
  const files = filesInEveryLayer(image);
  if (!files.includes(SERVER_ENTRY)) throw new Error(`${image} is not a Hive5 server image: ${SERVER_ENTRY} is not in its layers`);
  const found = proprietaryPaths(files);
  if (found.length) {
    throw new Error(`${image} contains Anthropic's proprietary software, which must not be redistributed (D178):\n${found.slice(0, LISTED_PER_IMAGE).join('\n')}\n(${found.length} paths)`);
  }
  console.log(`${image}: ${files.length} paths in all layers, no Claude Code CLI and no Claude Agent SDK`);
  console.log(run('docker', ['run', '--rm', '--interactive', '--network', 'none', '--entrypoint', 'node', image, '--input-type=module', '-'], LOAD_NEWEST_PLUGINS).trim());
}

if (import.meta.main) {
  try {
    main(process.argv[2]);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
