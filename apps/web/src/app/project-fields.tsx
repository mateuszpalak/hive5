import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Badge, Button, Field, Input, Textarea } from '@/ui';
import type { ProjectDraft, ProjectDraftErrors } from './project-draft';
import { projectSetupMessages } from './project-setup.messages';
import { projectMessages } from './project.messages';
import type { IntegrationSlug, IntegrationState } from './use-integration-states';

const APP_NAME: Readonly<Record<IntegrationSlug, string>> = { github: 'GitHub', linear: 'Linear', sentry: 'Sentry' };

interface FieldsProps {
  draft: ProjectDraft;
  errors: ProjectDraftErrors;
  onChange: (change: Partial<ProjectDraft>) => void;
}

export function ProjectGeneralFields({ draft, errors, onChange, disabled = false }: FieldsProps & { disabled?: boolean }) {
  const { t } = projectMessages.useT();
  return (
    <div className="space-y-4">
      <Field label={t('name')} error={errors.name}>
        {(p) => <Input {...p} value={draft.name} maxLength={120} disabled={disabled} onChange={(e) => onChange({ name: e.target.value })} placeholder={t('namePlaceholder')} data-autofocus />}
      </Field>
      <Field label={t('description')}>
        {(p) => <Textarea {...p} value={draft.description} maxLength={4000} rows={3} disabled={disabled} onChange={(e) => onChange({ description: e.target.value })} />}
      </Field>
    </div>
  );
}

export function IntegrationConnection({ slug, state, onConnect, children }: { slug: IntegrationSlug; state: IntegrationState; onConnect: () => void; children?: ReactNode }) {
  const { t } = projectSetupMessages.useT();
  return (
    <section aria-label={APP_NAME[slug]} className="space-y-2">
      <div className="flex min-h-control-md flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">{APP_NAME[slug]}</h4>
        {state !== 'unknown' && <Badge tone={state === 'connected' ? 'success' : 'neutral'}>{state === 'connected' ? t('connected') : t('notConnected')}</Badge>}
        {state === 'not_connected' && (
          <Button size="sm" variant="ghost" className="ml-auto" icon={<ArrowUpRight className="size-3.5" />} onClick={onConnect}>
            {t('connect')}
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}

export function ProjectIntegrationFields({
  draft,
  errors,
  onChange,
  stateOf,
  onConnect,
  legacyLinearTeam = false,
  sentryHelp,
}: FieldsProps & { stateOf: (slug: IntegrationSlug) => IntegrationState; onConnect: () => void; legacyLinearTeam?: boolean; sentryHelp?: string }) {
  const { t } = projectMessages.useT();
  const setup = projectSetupMessages.useT();
  return (
    <div className="space-y-5">
      <IntegrationConnection slug="linear" state={stateOf('linear')} onConnect={onConnect}>
        <Field label={t('edit.linearProject')} help={setup.t('linearHelp')}>
          {(p) => <Input {...p} value={draft.linearProjectId} onChange={(e) => onChange({ linearProjectId: e.target.value })} autoComplete="off" className="font-mono text-sm" />}
        </Field>
        {legacyLinearTeam && (
          <Field label={t('edit.linearTeam')} help={t('edit.linearTeamHelp')}>
            {(p) => <Input {...p} value={draft.linearTeamId} onChange={(e) => onChange({ linearTeamId: e.target.value })} autoComplete="off" />}
          </Field>
        )}
        <p className="text-xs text-muted">{t('edit.linearBoardsNote')}</p>
      </IntegrationConnection>
      <IntegrationConnection slug="sentry" state={stateOf('sentry')} onConnect={onConnect}>
        <Field label={t('edit.sentryProject')} help={sentryHelp ? `${setup.t('sentryHelp')} ${sentryHelp}` : setup.t('sentryHelp')} error={errors.sentryProject}>
          {(p) => <Input {...p} value={draft.sentryProject} onChange={(e) => onChange({ sentryProject: e.target.value })} placeholder="backend" autoComplete="off" className="font-mono text-sm" />}
        </Field>
      </IntegrationConnection>
    </div>
  );
}
