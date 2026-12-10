import type { Id, IsoDate } from '@hive/contracts';
import type { Db } from '../../../sdk.ts';

export interface SemanticSettings {
  semanticEnabled: boolean;
  updatedAt: IsoDate | null;
}

const SETTINGS_TTL_MS = 15_000;

export function createSemanticSettings(db: Db) {
  const settingsCache = new Map<Id, { value: SemanticSettings; at: number }>();

  async function settings(orgId: Id): Promise<SemanticSettings> {
    const cached = settingsCache.get(orgId);
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;
    const [row] = await db<{ semanticEnabled: boolean; updatedAt: IsoDate }[]>`
      SELECT semantic_enabled, updated_at FROM knowledge_settings WHERE org_id = ${orgId}`;
    const value: SemanticSettings = { semanticEnabled: row?.semanticEnabled ?? true, updatedAt: row?.updatedAt ?? null };
    settingsCache.set(orgId, { value, at: Date.now() });
    return value;
  }

  async function saveSettings(orgId: Id, input: { semanticEnabled: boolean }, userId: Id | null): Promise<SemanticSettings> {
    const [row] = await db<{ semanticEnabled: boolean; updatedAt: IsoDate }[]>`
      INSERT INTO knowledge_settings (org_id, semantic_enabled, updated_by)
      VALUES (${orgId}, ${input.semanticEnabled}, ${userId})
      ON CONFLICT (org_id) DO UPDATE SET semantic_enabled = EXCLUDED.semantic_enabled, updated_by = EXCLUDED.updated_by, updated_at = now()
      RETURNING semantic_enabled, updated_at`;
    const value: SemanticSettings = { semanticEnabled: row!.semanticEnabled, updatedAt: row!.updatedAt };
    settingsCache.set(orgId, { value, at: Date.now() });
    return value;
  }

  return { settings, saveSettings };
}
