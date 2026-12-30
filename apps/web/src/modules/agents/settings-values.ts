import { runEndOf } from '@hive/contracts';
import { useSession } from '@/shell';
import { useAutonomy } from './autonomy';
import { continueMessages } from './continue.messages';
import { networkStateLabel, useEgressSettings } from './egress';
import { useChainSettings } from './limit-guard';
import { usePermissionRules } from './permission-rules';
import { settingsValueMessages } from './settings-values.messages';
import { useStopRules } from './stop-rules';
import { MODE_LABEL, useWorktreeCleanups } from './worktree-cleanup';

const { t } = settingsValueMessages;

const joined = (...parts: (string | null)[]): string => parts.filter((part) => part !== null).join(' · ');

export function useRunEndValue(): string | null {
  const { settings } = useSession();
  return continueMessages.t(`settings.mode.${runEndOf(settings).mode}`);
}

export function useAutonomyValue(): string | null {
  const autonomy = useAutonomy({});
  const brake = useChainSettings();
  if (autonomy.isError || brake.isError || !autonomy.data || !brake.data) return null;
  const { org, orgIsDefault, channels } = brake.data;
  return joined(autonomy.data.label, orgIsDefault ? null : t('brake', { runs: org.maxRuns, percent: org.maxFiveHourPercent }), channels.length ? t('exceptions', { count: channels.length }) : null);
}

export function usePermissionRulesValue(): string | null {
  const { data, isError } = usePermissionRules();
  if (isError || !data) return null;
  return data.length ? t('rules', { count: data.length }) : t('noRules');
}

export function useStopRulesValue(): string | null {
  const { data, isError } = useStopRules();
  if (isError || !data) return null;
  return data.custom.length ? t('stopRules', { count: data.custom.length }) : t('noStopRules');
}

export function useNetworkValue(): string | null {
  const { data, isError } = useEgressSettings();
  if (isError || !data) return null;
  return joined(networkStateLabel(data), data.projects.length ? t('projects', { count: data.projects.length }) : null);
}

export function useWorktreesValue(): string | null {
  const { data, isError } = useWorktreeCleanups();
  if (isError || !data) return null;
  const waiting = data.cleanups.filter((c) => c.status === 'pending').length;
  const failed = data.cleanups.filter((c) => c.status === 'failed').length;
  return joined(MODE_LABEL[data.onMerge], waiting ? t('waiting', { count: waiting }) : null, failed ? t('failed', { count: failed }) : null);
}
