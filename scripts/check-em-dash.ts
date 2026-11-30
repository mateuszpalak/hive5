/**
 * Fails when a tracked (or new, not ignored) text file contains an em dash (U+2014), PLQ-475.
 * Write a colon, comma, period with a new sentence, parentheses or a plain hyphen instead.
 *
 *   node scripts/check-em-dash.ts          # part of `npm run check` and the CI lint job
 *
 * Exceptions, both immutable history that must not be edited:
 * - applied SQL migrations listed in APPLIED_MIGRATIONS (a new migration must not use it);
 * - published plugin and catalog versions (`plugins/<slug>/<semver>/`,
 *   `catalog/<kind>/<slug>/<semver>/`) other than the latest version of each item. The latest
 *   version must be clean, so a release with an em dash fails here.
 * Binary files (any NUL byte) are skipped.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const EM_DASH = String.fromCodePoint(0x2014); // not written literally, or this file would match

const APPLIED_MIGRATIONS = new Set([
  'apps/server/src/modules/agents/migrations/205_agents_safeguards.sql',
  'apps/server/src/modules/agents/migrations/206_agents_turn_usage.sql',
  'apps/server/src/modules/agents/migrations/223_agents_result_reviews.sql',
  'apps/server/src/modules/automations/migrations/604_automations_provenance.sql',
  'apps/server/src/modules/canvas/migrations/890_canvas_init.sql',
  'apps/server/src/modules/chat/migrations/100_chat_init.sql',
  'apps/server/src/modules/chat/migrations/102_chat_agent_runner.sql',
  'apps/server/src/modules/chat/migrations/104_chat_notifications.sql',
  'apps/server/src/modules/chat/migrations/106_chat_conversations.sql',
  'apps/server/src/modules/chat/migrations/107_chat_dm_mention_guests.sql',
  'apps/server/src/modules/knowledge/migrations/702_knowledge_code.sql',
  'apps/server/src/modules/marketplace/migrations/301_marketplace_channel_templates.sql',
  'apps/server/src/modules/marketplace/migrations/302_marketplace_channel_pins.sql',
  'apps/server/src/modules/workflows/migrations/504_workflows_provenance.sql',
]);

/** `plugins/<slug>/<semver>/…` or `catalog/<kind>/<slug>/<semver>/…` → item key and version */
const VERSIONED = /^((?:plugins\/[^/]+)|(?:catalog\/[^/]+\/[^/]+))\/(\d+)\.(\d+)\.(\d+)\//;

type Version = [number, number, number];

function versionOf(path: string): { item: string; version: Version } | null {
  const m = VERSIONED.exec(path);
  return m ? { item: m[1]!, version: [Number(m[2]), Number(m[3]), Number(m[4])] } : null;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);

const latest = new Map<string, Version>();
for (const path of files) {
  const v = versionOf(path);
  if (!v) continue;
  const known = latest.get(v.item);
  if (!known || compare(v.version, known) > 0) latest.set(v.item, v.version);
}

function allowed(path: string): boolean {
  if (APPLIED_MIGRATIONS.has(path)) return true;
  const v = versionOf(path);
  return v !== null && compare(v.version, latest.get(v.item)!) < 0;
}

const hits: string[] = [];
for (const path of files) {
  if (allowed(path)) continue;
  let buf: Buffer;
  try {
    buf = readFileSync(path);
  } catch {
    continue; // deleted in the working tree
  }
  if (buf.includes(0)) continue;
  const text = buf.toString('utf8');
  if (!text.includes(EM_DASH)) continue;
  text.split('\n').forEach((line, i) => {
    if (line.includes(EM_DASH)) hits.push(`${path}:${i + 1}: ${line.trim()}`);
  });
}

if (hits.length > 0) {
  console.error(`Em dash (U+2014) found in ${hits.length} line(s). Use a colon, comma, period, parentheses or a hyphen:`);
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log('No em dash outside applied migrations and published plugin/catalog versions.');
