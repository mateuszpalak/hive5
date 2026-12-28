import { useState } from 'react';
import { GitPullRequest } from 'lucide-react';
import { useSession } from '@/shell';
import { Field, ListEmpty, Select } from '@/ui';
import { prFixMessages } from './pr-fix.messages';
import { PrFixSettings } from './PrFixSwitch';

export function PrFixPanel() {
  const { t } = prFixMessages.useT();
  const { projects } = useSession();
  const [chosen, setChosen] = useState<string | null>(null);
  const project = projects.find((p) => p.id === chosen) ?? projects[0];
  if (!project) return <ListEmpty icon={<GitPullRequest />} title={t('noProjects')} />;
  return (
    <div className="space-y-4">
      <Field label={t('project')}>
        {(p) => (
          <Select {...p} value={project.id} onChange={(e) => setChosen(e.target.value)}>
            {projects.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <PrFixSettings key={project.id} projectId={project.id} />
    </div>
  );
}
