import type { Id } from '@hive/contracts';
import type { PluginKv } from '@hive/plugin-sdk';
import type { Db } from './db.ts';

/** PluginKv backed by the core `plugin_kv` table. `orgId` null = global scope. */
export function createPluginKv(db: Db, plugin: string, orgId: Id | null): PluginKv {
  const scope = orgId ?? '';
  return {
    async get<T>(key: string) {
      const [row] = await db<{ value: T }[]>`SELECT value FROM plugin_kv WHERE plugin = ${plugin} AND scope = ${scope} AND key = ${key}`;
      return row?.value;
    },
    async set(key, value) {
      await db`
        INSERT INTO plugin_kv (plugin, scope, key, value) VALUES (${plugin}, ${scope}, ${key}, ${db.json(value as never)})
        ON CONFLICT (plugin, scope, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    },
    async delete(key) {
      await db`DELETE FROM plugin_kv WHERE plugin = ${plugin} AND scope = ${scope} AND key = ${key}`;
    },
  };
}
