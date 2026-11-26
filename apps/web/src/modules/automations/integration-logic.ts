import type { Json, JsonObject } from '@hive/contracts';
import type { IntegrationSummary } from './types';

/** Project ↔ external resource mappings stored as extra integration settings. */
export const MAPPINGS: Record<string, { key: string; valueKey: string; title: string; help: string; placeholder: string; valueLabel: string }> = {
  github: {
    key: 'repos',
    valueKey: 'repo',
    title: 'Repozytoria projektów',
    help: 'Webhooki z tego repozytorium trafiają do projektu, a narzędzia agentów domyślnie używają repozytorium projektu.',
    placeholder: 'owner/repo',
    valueLabel: 'Repozytorium',
  },
  sentry: {
    key: 'projects',
    valueKey: 'sentryProject',
    title: 'Projekty Sentry',
    help: 'Błędy z projektu Sentry (slug) tworzą zadania w wybranym projekcie Hive5.',
    placeholder: 'slug-projektu',
    valueLabel: 'Projekt Sentry',
  },
};

export interface MappingRow {
  projectId: string;
  value: string;
}

export function mappingRows(slug: string, settings: JsonObject): MappingRow[] {
  const m = MAPPINGS[slug];
  if (!m) return [];
  const raw = settings[m.key];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return [];
    const projectId = r['projectId'];
    const value = r[m.valueKey];
    return typeof projectId === 'string' && typeof value === 'string' ? [{ projectId, value }] : [];
  });
}

/**
 * Settings patch for PUT /api/automations/integrations/:slug.
 * Secrets: typed value = set, cleared = null, untouched = omitted (kept on the server).
 */
export function buildSettingsPatch(i: Pick<IntegrationSummary, 'slug' | 'fields'>, values: Record<string, Json>, cleared: Set<string>, rows: MappingRow[]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const f of i.fields) {
    if (cleared.has(f.key)) {
      patch[f.key] = null;
      continue;
    }
    if (!(f.key in values)) continue;
    const v = values[f.key];
    if (f.type === 'secret' && (v === '' || v === undefined)) continue;
    patch[f.key] = typeof v === 'string' ? v.trim() : v;
  }
  const m = MAPPINGS[i.slug];
  if (m) {
    patch[m.key] = rows
      .filter((r) => r.projectId && r.value.trim())
      .map((r) => ({ projectId: r.projectId, [m.valueKey]: r.value.trim() }));
  }
  return patch;
}
