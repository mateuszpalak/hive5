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
  apiKey: z.string().trim().min(1, 'Podaj klucz API Linear'),
  team: z.string().trim().min(1, 'Podaj zespół Linear'),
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
  { key: 'apiKey', label: 'Klucz API Linear', type: 'secret', required: true, help: 'Linear → Settings → Security & access → Personal API keys.', placeholder: 'lin_api_…' },
  { key: 'team', label: 'Zespół', type: 'string', required: true, help: 'Klucz (np. ENG) lub ID zespołu Linear; kilka oddziel przecinkami.', placeholder: 'ENG' },
  { key: 'defaultProject', label: 'Domyślny projekt Hive5', type: 'string', required: false, help: 'Slug projektu Hive5, do którego trafiają zgłoszenia bez dopasowania.', placeholder: 'web-app' },
  {
    key: 'projectMapping',
    label: 'Mapowanie projektów',
    type: 'string',
    required: false,
    help: 'Pary „projekt Linear, etykieta:nazwa albo zespół Linear => slug projektu Hive5” (opcjonalnie „slug/tablica”) oddzielone przecinkami lub nowymi liniami. Pierwszeństwo: projekt Linear, etykieta, zespół. Bez mapowania zgłoszenie trafia na tablicę, do której przypisano jego zespół Linear (Zadania → Tablice).',
    placeholder: 'Website => web, etykieta:Płatności => platforma/platnosci',
  },
  { key: 'statusMapping', label: 'Mapowanie statusów', type: 'string', required: false, help: 'Opcjonalnie: „stan Linear => kolumna Hive5”, np. „QA => in_review”.', placeholder: 'QA => in_review' },
  {
    key: 'repoMapping',
    label: 'Mapowanie repozytoriów',
    type: 'string',
    required: false,
    help: 'Opcjonalnie: „etykieta Linear => repozytorium projektu” (slug, nazwa albo owner/nazwa), np. „backend => api”. Ustawia repozytorium nowego zadania, gdy etykiety wskazują dokładnie jedno.',
    placeholder: 'backend => api',
  },
  { key: 'webhookSecret', label: 'Sekret webhooka', type: 'secret', required: false, help: 'Signing secret webhooka Linear. Adres: <adres Hive5>/webhooks/linear/<ID organizacji> albo /api/plugins/linear/webhook?org=<ID organizacji>.' },
  { key: 'pushStatus', label: 'Wysyłaj zmiany statusu do Linear', type: 'boolean', required: false, default: true },
  { key: 'syncIntervalMinutes', label: 'Interwał synchronizacji (min)', type: 'number', required: false, default: 5, help: '0 wyłącza okresowy pull (zostaje webhook).' },
  { key: 'initialSyncDays', label: 'Pierwsza synchronizacja: dni wstecz', type: 'number', required: false, default: 30 },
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
