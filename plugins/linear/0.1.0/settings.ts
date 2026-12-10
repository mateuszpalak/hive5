import { z } from 'zod';
import type { SettingsField } from '@hive/plugin-sdk';

const boolish = z.preprocess((v) => {
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'tak', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'nie', 'off', ''].includes(s)) return false;
  }
  return v;
}, z.boolean());

const numberish = (def: number, min: number, max: number) =>
  z.preprocess((v) => (v === '' || v === null || v === undefined ? def : typeof v === 'string' ? Number(v) : v), z.number().int().min(min).max(max));

export const linearSettingsSchema = z.object({
  apiKey: z.string().trim().min(1, 'Enter the Linear API key'),
  team: z.string().trim().min(1, 'Enter the Linear team'),
  defaultProject: z.string().trim().default(''),
  projectMapping: z.string().default(''),
  statusMapping: z.string().default(''),
  repoMapping: z.string().default(''),
  webhookSecret: z.string().trim().default(''),
  pushStatus: boolish.default(true),
  syncIntervalMinutes: numberish(5, 0, 1440).default(5),
  initialSyncDays: numberish(30, 1, 3650).default(30),
});

export type LinearSettings = z.infer<typeof linearSettingsSchema>;

export const linearSettingsFields: SettingsField[] = [
  { key: 'apiKey', label: 'Linear API key', type: 'secret', required: true, help: 'Linear → Settings → Security & access → Personal API keys.', placeholder: 'lin_api_…' },
  { key: 'team', label: 'Team', type: 'string', required: true, help: 'The key (for example ENG) or ID of the Linear team; separate several with commas.', placeholder: 'ENG' },
  { key: 'defaultProject', label: 'Default Hive5 project', type: 'string', required: false, help: 'Slug of the Hive5 project that receives issues without a match.', placeholder: 'web-app' },
  {
    key: 'projectMapping',
    label: 'Project mapping',
    type: 'string',
    required: false,
    help: 'Pairs "Linear project, label:name or Linear team => Hive5 project slug" (optionally "slug/board") separated by commas or new lines. Precedence: Linear project, label, team. Without a mapping an issue goes to the board its Linear team is assigned to (Tasks → Boards).',
    placeholder: 'Website => web, label:Payments => platform/payments',
  },
  { key: 'statusMapping', label: 'Status mapping', type: 'string', required: false, help: 'Optional: "Linear state => Hive5 column", for example "QA => in_review".', placeholder: 'QA => in_review' },
  {
    key: 'repoMapping',
    label: 'Repository mapping',
    type: 'string',
    required: false,
    help: 'Optional: "Linear label => project repository" (slug, name or owner/name), for example "backend => api". Sets the repository of a new task when the labels point to exactly one.',
    placeholder: 'backend => api',
  },
  { key: 'webhookSecret', label: 'Webhook secret', type: 'secret', required: false, help: 'Signing secret of the Linear webhook. URL: <Hive5 URL>/webhooks/linear/<organization ID> or /api/plugins/linear/webhook?org=<organization ID>.' },
  { key: 'pushStatus', label: 'Send status changes to Linear', type: 'boolean', required: false, default: true },
  { key: 'syncIntervalMinutes', label: 'Sync interval (min)', type: 'number', required: false, default: 5, help: '0 turns off the periodic pull (the webhook stays).' },
  { key: 'initialSyncDays', label: 'First sync: days back', type: 'number', required: false, default: 30 },
];

/**
 * Parse "a => b, c => d" (also "a=b", "a: b", newline separated) into ordered pairs.
 * Keys are compared case-insensitively by callers; values are kept as written.
 */
export function parsePairs(input: string): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const raw of input.split(/[\n,;]+/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(.*?)\s*(?:=>|->|=|:)\s*(.*)$/.exec(line);
    if (!m) continue;
    const from = m[1]!.trim();
    const to = m[2]!.trim();
    if (from && to) out.push({ from, to });
  }
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

/** Team setting → ids and keys ("ENG, 6f0…" → { ids: ['6f0…'], keys: ['ENG'] }). */
export function parseTeams(team: string): { ids: string[]; keys: string[] } {
  const ids: string[] = [];
  const keys: string[] = [];
  for (const part of team.split(/[\s,;]+/)) {
    const v = part.trim();
    if (!v) continue;
    if (isUuid(v)) ids.push(v);
    else keys.push(v.toUpperCase());
  }
  return { ids, keys };
}
