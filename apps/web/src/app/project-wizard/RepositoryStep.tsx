import { GitBranch } from 'lucide-react';
import type { ProjectRepoSourceKind } from '@hive/contracts';
import { Field, Input, ListGroup, ListRow, Select } from '@/ui';
import { IntegrationConnection } from '../project-fields';
import { REPO_SOURCE_LABEL, repoSummary } from '../project-repos';
import { projectSetupMessages } from '../project-setup.messages';
import { projectMessages } from '../project.messages';
import type { IntegrationState } from '../use-integration-states';
import type { ProjectSetup } from './use-project-setup';

const WIZARD_SOURCES = ['github', 'url'] as const satisfies readonly ProjectRepoSourceKind[];

export function RepositoryStep({ setup, github, onConnect }: { setup: ProjectSetup; github: IntegrationState; onConnect: () => void }) {
  const { t } = projectMessages.useT();
  const wizard = projectSetupMessages.useT();
  const { repo, repos, repoErrors, changeRepo } = setup;
  const kind = repo.sourceKind === 'url' ? 'url' : 'github';
  return (
    <div className="space-y-5">
      {repos.length > 0 && (
        <section className="space-y-2" aria-label={wizard.t('repository.added')}>
          <h4 className="text-sm font-semibold">{wizard.t('repository.added')}</h4>
          <ListGroup>
            {repos.map((r) => (
              <ListRow key={r.id} leading={<GitBranch className="text-muted" aria-hidden />} title={r.name} description={repoSummary(r)} />
            ))}
          </ListGroup>
          <h4 className="pt-2 text-sm font-semibold">{wizard.t('repository.another')}</h4>
        </section>
      )}
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label={t('repos.source')}>
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => changeRepo({ sourceKind: e.target.value === 'url' ? 'url' : 'github' })}>
              {WIZARD_SOURCES.map((k) => (
                <option key={k} value={k}>
                  {REPO_SOURCE_LABEL[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t(`repos.label.${kind}`)} help={t(`repos.help.${kind}`)} error={repoErrors.source ?? repoErrors.name}>
          {(p) => (
            <Input
              {...p}
              value={repo.source}
              onChange={(e) => changeRepo({ source: e.target.value })}
              placeholder={kind === 'github' ? 'acme/payments' : 'https://git.example.com/acme/payments.git'}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="font-mono text-sm"
            />
          )}
        </Field>
      </div>
      <Field label={t('repos.branch')} help={t('edit.defaultBranchHelp')}>
        {(p) => <Input {...p} value={repo.defaultBranch} onChange={(e) => changeRepo({ defaultBranch: e.target.value })} placeholder="main" autoComplete="off" />}
      </Field>
      <IntegrationConnection slug="github" state={github} onConnect={onConnect}>
        <p className="text-xs text-muted">{wizard.t('repository.token')}</p>
      </IntegrationConnection>
    </div>
  );
}
