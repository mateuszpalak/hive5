import { useState } from 'react';
import { FolderKanban, Pencil, Plus } from 'lucide-react';
import type { Project } from '@hive/contracts';
import { Button, ListEmpty, ListGroup, ListRow, ListSection } from '@/ui';
import { useSession } from '../session';
import { CreateProjectDialog } from '../CreateProjectDialog';
import { EditProjectDialog } from '../EditProjectDialog';
import { ArchivedProjects } from '../ProjectLifecycle';
import { settingsMessages } from '../settings.messages';
import { SettingsPageAction } from './header-actions';

export function ProjectsPanel() {
  const { org, projects, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const { t } = settingsMessages.useT();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  return (
    <div className="space-y-5">
      <ListSection title={t('projects.title')} description={isAdmin ? t('projects.description') : undefined}>
        {isAdmin && (
          <SettingsPageAction>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              {t('projects.new')}
            </Button>
          </SettingsPageAction>
        )}
        {projects.length === 0 ? (
          <ListEmpty icon={<FolderKanban />} title={t('projects.emptyTitle')}>
            {isAdmin ? t('projects.emptyAdmin') : t('projects.empty')}
          </ListEmpty>
        ) : (
          <ListGroup>
            {projects.map((p) => {
              const row = {
                leading: <FolderKanban className="text-muted" aria-hidden />,
                title: p.name,
                description: projectSummary(p) || t('projects.noRepo'),
                meta: (
                  <>
                    <code className="hidden text-subtle sm:block">{p.slug}</code>
                    {isAdmin && <Pencil className="size-4 text-subtle" aria-hidden />}
                  </>
                ),
              };
              return isAdmin ? <ListRow key={p.id} {...row} onClick={() => setEditing(p)} /> : <ListRow key={p.id} {...row} />;
            })}
          </ListGroup>
        )}
        <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
        <EditProjectDialog project={editing} onClose={() => setEditing(null)} />
      </ListSection>
      {isAdmin && <ArchivedProjects orgId={org.id} />}
    </div>
  );
}

function projectSummary(p: Project): string {
  return [p.settings.githubRepo ? `GitHub: ${p.settings.githubRepo}` : null, p.settings.sentryProject ? `Sentry: ${p.settings.sentryProject}` : null, p.description || null]
    .filter(Boolean)
    .join(' · ');
}
