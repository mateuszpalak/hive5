import type { ReactNode } from 'react';
import { Bot, ListChecks, Settings2 } from 'lucide-react';
import type { Project, ProjectRepo } from '@hive/contracts';
import { useModuleEnabled } from '@/lib/org-modules';
import { ListGroup, ListRow } from '@/ui';
import { draftOf } from '../project-draft';
import { projectSetupMessages } from '../project-setup.messages';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3">
      <dt className="w-28 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function DoneStep({ project, repos, admin, onLeave }: { project: Project; repos: ProjectRepo[]; admin: boolean; onLeave: (to: string, search?: Record<string, string>) => void }) {
  const { t } = projectSetupMessages.useT();
  const tasksOn = useModuleEnabled('tasks');
  const agentsOn = useModuleEnabled('agents');
  const { linearProjects, sentryProject } = draftOf(project);
  const missing = <span className="text-subtle">{t('done.notSet')}</span>;
  return (
    <div className="space-y-5">
      {admin && (
        <dl className="space-y-1 text-sm">
          <Fact label={t('step.repository')}>{repos.length ? repos.map((r) => r.source).join(', ') : missing}</Fact>
          <Fact label="Linear">{linearProjects.length > 0 ? t('linear.count', { count: linearProjects.length }) : missing}</Fact>
          <Fact label="Sentry">{sentryProject || missing}</Fact>
        </dl>
      )}
      <section className="space-y-2" aria-label={t('done.next')}>
        <h4 className="text-sm font-semibold">{t('done.next')}</h4>
        <ListGroup>
          {tasksOn && <ListRow leading={<ListChecks className="text-muted" aria-hidden />} title={t('done.tasks')} description={t('done.tasksHint')} onClick={() => onLeave('/tasks')} />}
          {agentsOn && <ListRow leading={<Bot className="text-muted" aria-hidden />} title={t('done.agents')} description={t('done.agentsHint')} onClick={() => onLeave('/agents')} />}
          {admin && (
            <ListRow
              leading={<Settings2 className="text-muted" aria-hidden />}
              title={t('done.settings')}
              description={t('done.settingsHint')}
              onClick={() => onLeave('/settings', { tab: 'projects' })}
            />
          )}
        </ListGroup>
      </section>
    </div>
  );
}
