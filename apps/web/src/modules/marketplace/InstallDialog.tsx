import { ArrowRight, Check, Download, Link2 } from 'lucide-react';
import { Badge, Button, Dialog, Spinner, toast } from '@/ui';
import { useInstall, usePlan, useUpdate } from './api';
import { ItemIcon } from './components';
import { KIND_META, planSummary, pluralElements } from './lib';
import type { PlanStepView, CatalogKind } from './types';
import { marketplaceMessages } from './messages';

const { t } = marketplaceMessages;

export function PlanList({ steps }: { steps: PlanStepView[] }) {
  const { install, update, keep } = planSummary(steps);
  const row = (s: PlanStepView) => (
    <li key={`${s.kind}:${s.slug}`} className="flex items-center gap-3 px-3 py-2">
      <ItemIcon kind={s.kind} icon={null} slug={s.slug} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{s.name}</p>
        <p className="truncate text-xs text-muted">
          {KIND_META[s.kind].label}
          {s.requiredBy ? t('requiredBy', { slug: s.requiredBy.slug }) : ''}
        </p>
      </div>
      {s.action === 'update' ? (
        <span className="flex items-center gap-1 font-mono text-xs text-muted">
          {s.fromVersion}
          <ArrowRight className="size-3" />
          <span className="text-fg">{s.version}</span>
        </span>
      ) : (
        <span className="font-mono text-xs text-muted">{s.version}</span>
      )}
    </li>
  );
  return (
    <div className="space-y-3">
      {install.length > 0 && (
        <section>
          <h4 className="mb-1 text-xs font-semibold text-muted uppercase">{t('willInstall', { count: install.length })}</h4>
          <ul className="divide-y divide-border rounded-lg border border-border">{install.map(row)}</ul>
        </section>
      )}
      {update.length > 0 && (
        <section>
          <h4 className="mb-1 text-xs font-semibold text-muted uppercase">{t('willUpdate', { count: update.length })}</h4>
          <ul className="divide-y divide-border rounded-lg border border-border">{update.map(row)}</ul>
        </section>
      )}
      {keep.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Check className="size-3.5 text-success" />
          {t('alreadyInstalled')} {keep.map((s) => s.name).join(', ')}
        </p>
      )}
    </div>
  );
}

/** Confirms install / update after showing the dependency plan. */
export function InstallDialog({
  open,
  onClose,
  kind,
  slug,
  name,
  version,
  mode,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  /** called after a successful install/update (e.g. to open the settings tab) */
  onDone?: () => void;
  kind: CatalogKind;
  slug: string;
  name: string;
  version?: string;
  mode: 'install' | 'update';
}) {
  const plan = usePlan(kind, slug, version, open);
  const install = useInstall();
  const update = useUpdate();
  const pending = install.isPending || update.isPending;
  const steps = plan.data ?? [];
  const deps = steps.filter((s) => s.requiredBy && s.action !== 'keep').length;

  const confirm = () => {
    const input = { kind, slug, ...(version ? { version } : {}) };
    const mutation = mode === 'install' ? install : update;
    mutation.mutate(input, {
      onSuccess: (res) => {
        const changed = res.steps.filter((s) => s.action !== 'keep').length;
        toast.success(mode === 'install' ? t('installed', { name }) : t('updatedTo', { name, version: res.installation.version }), {
          description:
            kind === 'automation' && mode === 'install' ? t('fillInTheSettingsProject') : changed > 1 ? t('togetherWithDependencies', { pluralElements: pluralElements(changed) }) : undefined,
        });
        onClose();
        onDone?.();
      },
      onError: (err) => toast.error(mode === 'install' ? t('couldNotInstall') : t('couldNotUpdate'), { description: (err as Error).message }),
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={mode === 'install' ? t('install', { name }) : t('update2', { name })}
      description={
        deps > 0 ? (
          <span className="inline-flex items-center gap-1">
            <Link2 className="size-3.5" /> {t('requiresDeps', { elements: pluralElements(deps) })}
          </span>
        ) : (
          t('installationAppliesToTheWhole')
        )
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" icon={<Download className="size-4" />} onClick={confirm} loading={pending} disabled={plan.isLoading || !!plan.error} data-autofocus>
            {mode === 'install' ? t('install2') : t('updateAction')}
          </Button>
        </>
      }
    >
      {plan.isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : plan.error ? (
        <div className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{(plan.error as Error).message}</div>
      ) : (
        <PlanList steps={steps} />
      )}
      {mode === 'update' && <Badge className="mt-3">{t('settingsAndTheOnOff')}</Badge>}
    </Dialog>
  );
}
