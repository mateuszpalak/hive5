import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { errorMessage } from '@hive/contracts';
import { Button, ConfirmDialog, Dialog, SkeletonList, toast, WizardDialog, type WizardStep } from '@/ui';
import { useIntegration } from '../api';
import type { IntegrationSummary } from '../types';
import { connectMessages } from './connect.messages';
import { TestStep, TokenStep } from './ConnectionSteps';
import { DoneStep, hasEvents } from './DoneStep';
import { EventsStep } from './EventsStep';
import { ProjectsStep } from './ProjectsStep';
import { CONNECT_SERVICES, type ConnectSlug } from './services';
import { useConnect, type Connect, type SavedPart } from './use-connect';

type StepId = 'token' | 'test' | 'projects' | 'events' | 'done';

const DELIVERY_REFRESH_MS = 5000;

function wizardSteps(connect: Connect): WizardStep<StepId>[] {
  const { t } = connectMessages;
  const { slug, tested, testing, mapping, way, pollingChanged, secretTouched, isOn } = connect;
  const { name } = CONNECT_SERVICES[slug];
  const assigned = slug === 'github' ? mapping.github.length : mapping.sentry.length;
  return [
    { id: 'token', label: t('step.token'), title: t('token.title', { name }), description: t('token.lead', { name }) },
    { id: 'test', label: t('step.test'), title: t('test.title'), description: t('test.lead', { name }), valid: !testing && tested?.ok === true },
    {
      id: 'projects',
      label: t(`step.projects.${slug}`),
      title: t(`projects.title.${slug}`),
      description: t(`projects.lead.${slug}`),
      optional: assigned === 0 || mapping.changed,
      valid: assigned > 0 || mapping.changed,
    },
    {
      id: 'events',
      label: t('step.events'),
      title: t('events.title'),
      description: t('events.lead', { name }),
      optional: way === 'polling' ? pollingChanged : secretTouched || !hasEvents(connect),
      valid: way === 'polling' || secretTouched || hasEvents(connect),
    },
    { id: 'done', label: t('step.done'), title: t(isOn ? (tested?.ok ? 'done.title' : 'done.titleUntested') : 'done.titleOff', { name }), description: t('done.lead') },
  ];
}

function closingText(connect: Connect): { saved: string; missing: string } {
  const { t } = connectMessages;
  const { slug, saved, mapping } = connect;
  const nameOf = (part: SavedPart) => (part === 'projects' ? t(`part.projects.${slug}`) : t(`part.${part}`));
  const missing: SavedPart[] = [];
  if ((slug === 'github' ? mapping.github : mapping.sentry).length === 0) missing.push('projects');
  if (!hasEvents(connect)) missing.push('events');
  return {
    saved: saved.size ? t('close.saved', { parts: [...saved].map(nameOf).join(', ') }) : t('close.nothing'),
    missing: saved.size && missing.length ? t('close.missing', { parts: missing.map(nameOf).join(', ') }) : '',
  };
}

interface WizardProps {
  slug: ConnectSlug;
  open: boolean;
  onClose: () => void;
}

function ConnectSteps({ slug, open, onClose, integration, step: current, onStep }: WizardProps & { integration: IntegrationSummary; step: StepId; onStep: (step: StepId) => void }) {
  const { t } = connectMessages.useT();
  const navigate = useNavigate();
  const connect = useConnect(slug, integration);
  const [leaving, setLeaving] = useState<{ then: () => void } | null>(null);
  const { name } = CONNECT_SERVICES[slug];
  const steps = wizardSteps(connect);
  const text = closingText(connect);

  const go = (id: StepId) => {
    connect.forget();
    onStep(id);
  };
  const leave = (then: () => void) => {
    setLeaving(null);
    if (current !== 'done' && connect.saved.size) toast.success(t('close.toast', { name }), text.missing ? { description: text.missing } : undefined);
    connect.discard();
    onClose();
    then();
  };
  const requestLeave = (then: () => void = () => {}) => {
    if (connect.busy) return;
    if (connect.unsaved) setLeaving({ then: () => leave(then) });
    else leave(then);
  };
  const saveAndGo = async (save: () => Promise<boolean>, to: StepId) => {
    if (await save()) go(to);
  };
  const next = () => {
    if (current === 'token') {
      if (!connect.checkConnection()) return;
      go('test');
      if (!connect.tested) void connect.testConnection();
    } else if (current === 'test') void saveAndGo(connect.saveConnection, 'projects');
    else if (current === 'projects') void saveAndGo(connect.saveMapping, 'events');
    else if (current === 'events') void saveAndGo(connect.way === 'polling' ? connect.savePolling : connect.secretTouched ? connect.saveSecret : () => Promise.resolve(true), 'done');
  };
  const skip = () => {
    if (current === 'projects') connect.mapping.clear();
    if (current === 'events') connect.setSecret(null);
    go(current === 'projects' ? 'events' : 'done');
  };
  const saves =
    (current === 'test' && (connect.changed || !connect.isOn)) ||
    (current === 'projects' && connect.mapping.changed) ||
    (current === 'events' && (connect.way === 'polling' ? connect.pollingChanged : connect.secretTouched));

  return (
    <>
      <WizardDialog
        open={open}
        onClose={() => requestLeave()}
        title={t('title', { name })}
        steps={steps}
        current={current}
        onStep={go}
        onNext={next}
        onSkip={skip}
        onFinish={() => requestLeave()}
        busy={connect.busy || (current === 'projects' && connect.testing)}
        {...(saves ? { nextLabel: t('saveAndContinue') } : {})}
      >
        {current === 'token' && <TokenStep connect={connect} />}
        {current === 'test' && <TestStep connect={connect} onBack={() => go('token')} onAnyway={() => void saveAndGo(connect.saveConnection, 'projects')} />}
        {current === 'projects' && <ProjectsStep connect={connect} />}
        {current === 'events' && <EventsStep connect={connect} />}
        {current === 'done' && <DoneStep connect={connect} onLeave={(to, search) => requestLeave(() => void navigate({ to, search } as never))} />}
        {connect.failure && (
          <div role="alert" className="mt-4 text-sm">
            <p className="font-medium text-danger">{t('couldNotSave')}</p>
            <p className="text-muted">{connect.failure}</p>
          </div>
        )}
      </WizardDialog>
      <ConfirmDialog
        open={leaving !== null}
        onClose={() => setLeaving(null)}
        onConfirm={() => leaving?.then()}
        danger
        title={t('close.title')}
        description={[t('close.lost'), text.saved, text.missing].filter(Boolean).join(' ')}
        confirmLabel={t('close.confirm')}
      />
    </>
  );
}

export function IntegrationWizard({ slug, open, onClose }: WizardProps) {
  const { t } = connectMessages.useT();
  const [step, setStep] = useState<StepId>('token');
  const { data, error, refetch } = useIntegration(slug, { enabled: open, refetchInterval: open && (step === 'events' || step === 'done') ? DELIVERY_REFRESH_MS : false });
  const { name } = CONNECT_SERVICES[slug];
  if (data) return <ConnectSteps slug={slug} open={open} onClose={onClose} integration={data} step={step} onStep={setStep} />;
  return (
    <Dialog open={open} onClose={onClose} title={t('title', { name })} size="lg">
      <div className="min-h-[36rem] sm:min-h-[27.5rem]">
        {error ? (
          <div role="alert" className="space-y-3 text-sm">
            <p className="font-medium text-danger">{t('loadFailed', { name })}</p>
            <p className="text-muted">{errorMessage(error)}</p>
            <Button variant="outline" onClick={() => void refetch()}>
              {t('loadAgain')}
            </Button>
          </div>
        ) : (
          <SkeletonList rows={4} />
        )}
      </div>
    </Dialog>
  );
}
