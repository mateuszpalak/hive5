import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ModuleSlot, slotEntries } from '@/lib/slots';
import { useModulesOff } from '@/lib/org-modules';
import { ConfirmDialog, toast, WizardDialog, type WizardStep } from '@/ui';
import { uiMessages } from '@/ui/messages';
import { ProjectGeneralFields, ProjectIntegrationFields } from '../project-fields';
import { projectSetupMessages } from '../project-setup.messages';
import { projectMessages } from '../project.messages';
import { useSession } from '../session';
import { INTEGRATIONS_TAB, useIntegrationStates } from '../use-integration-states';
import { DoneStep } from './DoneStep';
import { RepositoryStep } from './RepositoryStep';
import { useProjectSetup, type ProjectSetup, type StepFailure } from './use-project-setup';

type StepId = 'project' | 'repository' | 'integrations' | 'autonomy' | 'done';

function wizardSteps(setup: ProjectSetup, admin: boolean, autonomy: boolean): WizardStep<StepId>[] {
  const { t } = projectSetupMessages;
  const integrationsTyped = setup.draft.linearProjectId.trim() !== '' || setup.draft.sentryProject.trim() !== '';
  const hasRepo = setup.repos.length > 0;
  return [
    {
      id: 'project',
      label: t('step.project'),
      title: t('project.title'),
      description: setup.project && !admin ? t('project.adminEdits') : admin ? t('project.lead') : t('project.leadMember'),
      valid: setup.draft.name.trim() !== '',
    },
    ...(admin
      ? [
          {
            id: 'repository' as const,
            label: t('step.repository'),
            title: t('repository.title'),
            description: t('repository.lead'),
            optional: !hasRepo || setup.repoTyped,
            valid: hasRepo || setup.repoTyped,
          },
          {
            id: 'integrations' as const,
            label: t('step.integrations'),
            title: t('integrations.title'),
            description: t('integrations.lead'),
            optional: true,
            valid: integrationsTyped,
          },
        ]
      : []),
    ...(autonomy ? [{ id: 'autonomy' as const, label: t('step.autonomy'), title: t('autonomy.title'), description: t('autonomy.lead') }] : []),
    { id: 'done', label: t('step.done'), title: t('done.title', { name: setup.project?.name ?? '' }), description: t('done.lead') },
  ];
}

function Failure({ failure }: { failure: StepFailure }) {
  return (
    <div role="alert" className="mt-4 text-sm">
      <p className="font-medium text-danger">{failure.title}</p>
      <p className="text-muted">{failure.detail}</p>
    </div>
  );
}

export function ProjectWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { hasRole } = useSession();
  const { t } = projectSetupMessages.useT();
  const navigate = useNavigate();
  useModulesOff();
  const admin = hasRole('admin');
  const setup = useProjectSetup();
  const [current, setCurrent] = useState<StepId>('project');
  const [discard, setDiscard] = useState<{ then: () => void } | null>(null);
  const stateOf = useIntegrationStates(open && admin && setup.project !== null);
  const steps = wizardSteps(setup, admin, slotEntries('project.autonomy').length > 0);
  const { project } = setup;

  const go = (id: StepId) => {
    setup.forget();
    setCurrent(id);
  };
  const forward = () => {
    const following = steps[steps.findIndex((s) => s.id === current) + 1];
    if (following) go(following.id);
  };
  const next = async () => {
    const save = { project: setup.saveGeneral, repository: setup.saveRepo, integrations: setup.saveIntegrations, autonomy: null, done: null }[current];
    if (!save || (await save())) forward();
  };
  const skip = () => {
    if (current === 'repository') setup.skipRepo();
    if (current === 'integrations') setup.skipIntegrations();
    forward();
  };
  const leave = (then: () => void = () => {}) => {
    setDiscard(null);
    if (project && current !== 'done') {
      toast.success(projectMessages.t('create.done', { name: project.name }), admin ? { description: t('closed.later') } : undefined);
    }
    onClose();
    then();
  };
  const requestLeave = (then?: () => void) => {
    if (setup.busy) return;
    if (setup.unsaved) setDiscard({ then: () => leave(then) });
    else leave(then);
  };
  const goTo = (to: string, search?: Record<string, string>) => requestLeave(() => void navigate({ to, ...(search ? { search } : {}) } as never));
  const connect = () => goTo('/settings', { tab: INTEGRATIONS_TAB });

  return (
    <>
      <WizardDialog
        open={open}
        onClose={() => requestLeave()}
        title={projectMessages.t('create.title')}
        steps={steps}
        current={current}
        onStep={go}
        onNext={() => void next()}
        onSkip={skip}
        onFinish={() => requestLeave()}
        busy={setup.busy}
        {...(current === 'project' && !project ? { nextLabel: t('project.create') } : {})}
        {...(current === 'repository' && setup.repoTyped ? { nextLabel: t('repository.add') } : {})}
      >
        {current === 'project' && <ProjectGeneralFields draft={setup.draft} errors={{}} onChange={setup.changeDraft} disabled={project !== null && !admin} />}
        {current === 'repository' && <RepositoryStep setup={setup} github={stateOf('github')} onConnect={connect} />}
        {current === 'integrations' && <ProjectIntegrationFields draft={setup.draft} errors={setup.draftErrors} onChange={setup.changeDraft} stateOf={stateOf} onConnect={connect} />}
        {current === 'autonomy' && project && <ModuleSlot name="project.autonomy" props={{ projectId: project.id, projectName: project.name }} />}
        {current === 'done' && project && <DoneStep project={project} repos={setup.repos} admin={admin} onLeave={goTo} />}
        {setup.failure && <Failure failure={setup.failure} />}
      </WizardDialog>
      <ConfirmDialog
        open={discard !== null}
        onClose={() => setDiscard(null)}
        onConfirm={() => discard?.then()}
        danger
        title={uiMessages.t('form.leaveTitle')}
        description={project ? t('failed.discardStep', { name: project.name }) : uiMessages.t('form.leaveDescription')}
        confirmLabel={uiMessages.t('form.leave')}
      />
    </>
  );
}
