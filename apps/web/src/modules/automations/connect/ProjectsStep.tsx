import { Badge, Button, Field, Input, Select } from '@/ui';
import { connectMessages } from './connect.messages';
import { testHint } from './services';
import type { Connect } from './use-connect';

interface AssignedRow {
  key: string;
  value: string;
  project: string;
  used: boolean;
}

function assignedRows({ slug, mapping }: Connect): AssignedRow[] {
  if (slug === 'github') return mapping.github.map((r) => ({ key: `${r.projectId}:${r.repo}`, value: r.repo, project: r.projectName, used: true }));
  return mapping.sentry.map((r, i) => ({
    key: `${r.projectId}:${r.sentryProject}:${i}`,
    value: r.sentryProject,
    project: r.repoName ? `${r.projectName} · ${r.repoName}` : r.projectName,
    used: r.used,
  }));
}

function AccessResult({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, tested, testing, saved } = connect;
  if (slug !== 'github' || !saved.has('projects') || testing || !tested) return null;
  if (tested.ok) return <p className="text-sm text-muted">{t('projects.access')}</p>;
  const hint = testHint(tested.message);
  return (
    <div className="space-y-1 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone="warning">{t('test.failed')}</Badge>
        <span>{t('projects.noAccess')}</span>
      </p>
      <p className="[overflow-wrap:anywhere] text-muted">{tested.message}</p>
      {hint === 'access' && <p className="text-pretty text-muted">{t('hint.access')}</p>}
    </div>
  );
}

export function ProjectsStep({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, mapping, mappingError, busy, testing, saveMapping } = connect;
  const rows = assignedRows(connect);
  return (
    <div className="space-y-5">
      {mapping.projects.length === 0 ? (
        <p className="text-sm text-muted">{t('projects.none')}</p>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('projects.project')}>
              {(p) => (
                <Select {...p} value={mapping.projectId} onChange={(e) => mapping.choose(e.target.value)}>
                  {mapping.projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t(`projects.value.${slug}`)} help={t(`projects.help.${slug}`)} error={mappingError}>
              {(p) => (
                <Input
                  {...p}
                  value={mapping.value}
                  onChange={(e) => mapping.type(e.target.value)}
                  placeholder={slug === 'github' ? 'acme/shop' : 'shop-web'}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="font-mono text-sm"
                />
              )}
            </Field>
          </div>
          <Button variant="outline" loading={busy || testing} disabled={!mapping.changed} onClick={() => void saveMapping()}>
            {t(slug === 'github' ? 'projects.add' : 'projects.save')}
          </Button>
        </div>
      )}
      <div role="status">
        <AccessResult connect={connect} />
      </div>
      {rows.length > 0 && (
        <section aria-label={t('projects.set')} className="space-y-1.5">
          <h4 className="text-small font-medium text-ink">{t('projects.set')}</h4>
          <ul className="divide-y divide-line rounded-lg border border-line text-sm">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <code className="min-w-0 font-mono text-xs break-all">{r.value}</code>
                <span className="text-muted">{r.project}</span>
                {!r.used && <Badge tone="neutral">{t('projects.notUsed')}</Badge>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
