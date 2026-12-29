import { AUTONOMY_LEVEL_LABEL, agentNetworkRefusal } from '@hive/contracts';
import { useSession } from '@/shell';
import { networkMessages } from '../network.messages';
import { safetyMessages } from './messages';
import type { SafetySnapshot, SafetyTarget } from './model';
import type { useAutonomyExceptions } from './use-exceptions';

type AutonomyExceptions = ReturnType<typeof useAutonomyExceptions>;

function autonomyItems(snapshot: SafetySnapshot, exceptions: AutonomyExceptions): string[] {
  const { t } = safetyMessages;
  const own = snapshot.autonomy.settings.find((s) => s.scope === 'org' && s.userId !== null);
  const places = (exceptions.data?.found ?? []).map(({ scope, name, level, onlyMe }) =>
    t(onlyMe ? 'exceptions.placeForMe' : 'exceptions.place', { place: t(`exceptions.${scope}`, { name }), value: AUTONOMY_LEVEL_LABEL[level].label }),
  );
  return [...(own ? [t('exceptions.ownLevel', { level: AUTONOMY_LEVEL_LABEL[own.level].label })] : []), ...places];
}

function networkItems(snapshot: SafetySnapshot, target: SafetyTarget, agents: AutonomyExceptions['agents']): string[] {
  const { t } = safetyMessages;
  const projects = snapshot.network.projects.map((p) => t('exceptions.project', { name: p.projectName }));
  const widened = agents.flatMap(({ name, network }) => {
    if (!network || network.mode === 'allowlist') return [];
    const refused = agentNetworkRefusal(network, target) !== null;
    return [t(refused ? 'exceptions.agentRefused' : 'exceptions.place', { place: t('exceptions.agent', { name }), value: networkMessages.t(`mode.${network.mode}`) })];
  });
  return [...projects, ...widened];
}

function ExceptionList({ title, items }: { title: string; items: readonly string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h5 className="text-small font-medium">{title}</h5>
      <ul className="text-small text-muted">
        {items.map((item, i) => (
          <li key={`${i}-${item}`} className="[overflow-wrap:anywhere]">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Exceptions({ snapshot, target, exceptions }: { snapshot: SafetySnapshot; target: SafetyTarget; exceptions: AutonomyExceptions }) {
  const { t } = safetyMessages.useT();
  const { projects } = useSession();
  const checking = !exceptions.data && !exceptions.incomplete;
  const lists = [
    { title: t('part.autonomy'), items: autonomyItems(snapshot, exceptions) },
    {
      title: t('part.brake'),
      items: snapshot.brake.channels.map(({ channelName, limits }) =>
        t('exceptions.place', { place: t('exceptions.channel', { name: channelName }), value: t('exceptions.limits', { runs: limits.maxRuns, percent: limits.maxFiveHourPercent }) }),
      ),
    },
    { title: t('part.network'), items: networkItems(snapshot, target, exceptions.agents) },
    { title: t('part.gates'), items: (snapshot.gates?.projects ?? []).map((row) => t('exceptions.project', { name: projects.find((p) => p.id === row.projectId)?.name ?? '?' })) },
  ];
  const none = lists.every((list) => list.items.length === 0);
  return (
    <section aria-label={t('exceptions.title')} aria-busy={checking} className="space-y-2">
      <h4 className="text-sm font-semibold">{t('exceptions.title')}</h4>
      <p className="text-small text-pretty text-muted">{t('exceptions.lead')}</p>
      {lists.map((list) => (
        <ExceptionList key={list.title} {...list} />
      ))}
      {none && !checking && !exceptions.incomplete && <p className="text-small text-muted">{t('exceptions.none')}</p>}
      {exceptions.incomplete && <p className="text-small text-pretty">{t('exceptions.incomplete')}</p>}
    </section>
  );
}
