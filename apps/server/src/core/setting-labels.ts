import type { AppPlugin } from '@hive/plugin-sdk';

interface SettingsError {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}

export function settingLabels(plugin: Pick<AppPlugin, 'settingsFields'>, error: SettingsError): string {
  const labels = error.issues.map(({ path, message }) => {
    const key = path[0];
    return key === undefined ? message : (plugin.settingsFields.find((field) => field.key === key)?.label ?? String(key));
  });
  return [...new Set(labels)].join(', ');
}
