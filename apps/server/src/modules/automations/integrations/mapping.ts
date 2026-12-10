import type { AppProjectMapping, Id, JsonObject } from '@hive/contracts';

export type ProjectMapping = ReturnType<typeof createProjectMapping>;

export function createProjectMapping() {
  const byApp = new Map<string, AppProjectMapping>();

  function register(mapping: AppProjectMapping): () => void {
    byApp.set(mapping.app, mapping);
    return () => {
      if (byApp.get(mapping.app) === mapping) byApp.delete(mapping.app);
    };
  }

  async function withMapping(orgId: Id, slug: string, settings: JsonObject): Promise<JsonObject> {
    const mapping = byApp.get(slug);
    return mapping ? mapping.withMapping(orgId, settings) : settings;
  }

  async function withProject(orgId: Id, slug: string, payload: JsonObject): Promise<JsonObject> {
    const base: JsonObject = { ...payload };
    delete base['repoId'];
    const mapping = byApp.get(slug);
    return mapping ? mapping.withProject(orgId, base) : base;
  }

  async function checkSettingsPatch(orgId: Id, slug: string, patch: Record<string, unknown>): Promise<void> {
    await byApp.get(slug)?.checkSettingsPatch?.(orgId, patch);
  }

  return { register, withMapping, withProject, checkSettingsPatch };
}
